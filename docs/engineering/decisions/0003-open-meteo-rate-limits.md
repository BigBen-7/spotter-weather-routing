# 0003: Open-Meteo rate limits, forecast cache and Retry-After

Date: 2026-12-06. Status: implemented, awaiting owner review.

## What happened

An analysis on the deployed app failed with "Open-Meteo rate limit reached". Render's log
showed `Open-Meteo attempt 1 failed: provider_rate_limited` at 10:32:31 UTC and `attempt 2` at
10:32:36 UTC.

## What the code and the documentation establish

Confirmed:

- Those two log lines come only from `get_with_retry` after Open-Meteo answered HTTP 429.
  Spotter's own pacing limiter raises before that log call, so it cannot produce them. The
  failure was a real 429 from Open-Meteo, twice, on the same call.
- A typical analysis sends one time-zone request (cost 1) and one forecast request for each 100
  unique checkpoint locations. Each request is charged to Spotter's pacing budget by its
  location count, and again for a retry.
- A limited time-zone lookup ends the analysis with the error the user saw (HTTP 503). A limit
  on the forecast batches instead gives a 200 response with Unknown weather and a warning.
- Open-Meteo's terms (https://open-meteo.com/en/terms) limit the free tier to 600 calls a
  minute, 5,000 an hour and 10,000 a day, "applied by IP addresses and application", and state
  that hosts such as Render may be limited earlier than expected. Its pricing page
  (https://open-meteo.com/en/pricing) says requests with more than 10 variables or more than
  two weeks count as several calls.
- Neither page, nor the API documentation (https://open-meteo.com/en/docs), documents the status
  or body of a rate-limit response, or a `Retry-After` header.
- The old helper read only a numeric `Retry-After`, capped it at 5 s, and then made the retry.

Not established:

- Which call was limited. The user saw the error and not Unknown checkpoints, which points to
  the time-zone lookup, but the logs do not name the call.
- Whether Open-Meteo sent `Retry-After`. The value was not logged. The 5 s between the log lines
  is the 1 s default pause plus two round trips, or a header of 5 s or more that was capped;
  the logs cannot tell these apart.
- Why the limit was reached. A shared Render outbound address is a possible contributing
  factor, as Open-Meteo's own terms say. Spotter's own usage cannot be shown to be the cause
  from these logs: a single analysis is a handful of requests, far below the limits.

## Decisions

**Forecast cache** (`providers/cache.py`, used by `OpenMeteoClient`).

- In process memory, thread-safe, no new dependency or service. The service runs one worker with
  several threads, so one cache is shared by every request.
- One entry per location (4 decimals, as sent), hour range, endpoint and request shape
  (variables, units, time format, zone). A different hour range is a different entry, so a
  forecast is never reused for hours it does not cover. Origin time zones are cached by
  location.
- Only a forecast that was read successfully is stored. 429s, other failures, unreadable
  locations and timeouts are never stored.
- Lifetime 10 minutes from retrieval (a hit does not extend it), at most 400 entries (about
  13 MB for 72-hour windows, at worst about 80 MB for 15-day ones), least recently used entry evicted first, expired entries dropped before live ones. Both are settings;
  0 turns the cache off.
- **Single flight.** A call first claims each key under one lock: a hit, a key it will fetch,
  or a key another thread is already fetching. It fetches its own keys (batched, in order),
  then waits for the others. A failure in the fetching thread is passed to threads waiting for
  the same key and is not stored, so they do not repeat a request that just failed. Owners
  finish before they wait, so threads cannot wait on each other, and a `finally` releases
  waiters if the fetch raises.
- **Honest retrieval time.** Each forecast carries the time it was retrieved. The response's
  `forecast.retrieved_at_utc` is the oldest of the forecasts used, so cached weather never
  appears newly retrieved. The field and its type are unchanged.
- Not cached: TomTom results, and anything in the frontend.

**429 handling** (`providers/http.py`, `providers/openmeteo.py`).

- `Retry-After` is read as delta-seconds or an HTTP date. It is reported up to a maximum that
  depends on the provider (see "Provider-specific cooldown maximums" below). Anything
  else (missing, empty, negative, `1e3`, `nan`) is unusable.
- A requested wait within the request's budget (10 s for Open-Meteo, 5 s by default, so
  TomTom's retries are unchanged in that respect) is waited, then the single retry is made.
  A longer wait means no retry within the request. Retrying early would only add to the
  throttling.
- With no usable header, a 429 waits 5 s (bounded by the budget) before its one retry; other
  transient failures keep the 1 s pause.
- After a real 429, Spotter stops calling Open-Meteo for the stated time, or 60 s (the
  per-minute window) without one, shared by all threads and requests. Repeat requests fail
  immediately, and the retry in other threads is not sent. Cached forecasts are still served.
- Spotter's own pacing budget and this pause are marked `local` and are logged as such, so the
  log distinguishes them from Open-Meteo's own 429.
- Logs name the provider, attempt and error code only, never a URL or key.
- The API adds `details.retry_after_seconds` and a `Retry-After` header to a 503
  `provider_rate_limited` when a wait is known. The code and status are unchanged and it stays
  distinct from Spotter's own 429 `rate_limited`. When the failure is on forecast batches the
  response is still 200 with Unknown checkpoints and the existing `rate_limited` warning; no
  weather is invented.

## Consequences

- A shared test-suite behaviour changed deliberately: the former test that capped a 900 s
  `Retry-After` at 5 s and retried was replaced, because that is the behaviour this change
  removes. TomTom shares the helper, so a TomTom 429 with a long `Retry-After` is also not
  retried, and one without the header now waits 5 s instead of 1 s.
- Repeating an identical analysis within 10 minutes makes no Open-Meteo calls, if TomTom
  returns the same route times. It is not a general fix for a shared IP being limited.
- The frontend is unchanged. It already reads `retry_after_seconds` only for HTTP 429, so the
  new field on a 503 is ignored there.

## Diagnostic logging (added 2026-12-06)

After a production analysis returned `retry_after_seconds: 900` twice, it could not be told
whether 900 was Open-Meteo's value or the cap, nor which limit was hit. Each Open-Meteo HTTP 429
(not TomTom's) now logs one line per attempt, and nothing else changes: the cap, the pause, the
retry, the cache and the API are as before.

```
Open-Meteo rate limit diagnostic: status=429 attempt=1 locations=65 retry_after_raw="900" retry_after_parsed_s=900.0 retry_after_effective_s=900.0 reason="Daily API request limit exceeded. Please try again tomorrow."
```

- `retry_after_raw`: the header as sent, quoted, printable ASCII only, at most 64 characters, or
  `none`. `retry_after_parsed_s`: what it asks for before any cap (`none` if missing or
  unreadable). `retry_after_effective_s`: after the provider's cap, the duration actually used (24 h for
  Open-Meteo). Parsed above effective means the cap applied.
- `reason`: the JSON body's `reason` string only, quoted, at most 200 characters, or `none` if
  the body is not JSON or has no string `reason`. Other body content is never read into the log.
- `locations`: 1 for the time-zone lookup, otherwise the batch size.
- Addresses, `key=`/`apikey=`/`token=` values and coordinate-like numbers in free text are
  replaced. The request URL, key and coordinates are never logged.

## Provider-specific cooldown maximums (added 2026-12-06)

**What the diagnostic showed.** A production 429 carried `Retry-After: 42177` and the reason
"Daily API request limit exceeded. Please try again tomorrow." That is a daily limit on the
shared Render address, not a burst. The single 900 s cap then reported 900 s and held calls for
only 15 minutes, so a later analysis would have called Open-Meteo again, been refused again, and
shown a countdown that was wrong by about 11 hours.

**Decision.**

- Each provider has its own maximum for a `Retry-After`. Open-Meteo: **24 hours**
  (`MAX_COOLDOWN_S` in `providers/openmeteo.py`). TomTom: **900 s**, unchanged
  (`MAX_RETRY_AFTER_S` in `providers/http.py`, the default). The maximum only stops a malformed
  or absurd header from holding Spotter off for longer than a day.
- The duration is parsed once, capped once, and that one **effective duration** is used for
  everything: the provider cooldown, the error's `retry_after_seconds` (body), the
  `Retry-After` response header, and `retry_after_effective_s` in the diagnostic line. They
  cannot disagree.
- During the cooldown, an analysis is rejected locally with the same 503 and the remaining time,
  without calling Open-Meteo. Cached forecasts are still used first.
- Unchanged: the cache, batching, pacing, the single retry (still not made for a wait above the
  request's budget), and the 60 s fallback for a missing, empty, negative or malformed header.
  HTTP dates and delta-seconds both work.
- The frontend shows long waits in hours and days (`formatWait`) and keeps Try again and the
  form disabled until the server's duration ends. It never invents a duration or retries by
  itself.

**Limits.** The cooldown is in process memory. A Render restart or sleep forgets it, and the
next request costs one Open-Meteo call, which is refused and starts the cooldown again. The cause
(Open-Meteo's per-IP limits on shared hosting) is not fixed by this change; an Open-Meteo API key
is already supported through `OPEN_METEO_API_KEY` and is a separate decision.

**Tests.** 42,177 s honoured through the adapter, the cache tests and the API; above a day
capped at 86,400; the cooldown and the response using the same duration; a second request during
the cooldown makes no Open-Meteo call; TomTom's 900 s cap and no-retry behaviour unchanged;
missing and malformed headers fall back to 60 s; the diagnostic's effective value matches the
duration applied. Frontend: `formatWait` from seconds to days, both controls disabled for a
42,177 s wait and enabled when it ends, no automatic retry (Vitest and Playwright).
