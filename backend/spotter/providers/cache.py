"""A small in-memory cache with a time limit, a size limit and one request per key.

It lives in one process and is shared by that process's threads, which is how the service
runs (one worker, several threads). Nothing is shared between processes or kept across a
restart.

Callers use it in three steps, so that identical requests made at the same moment reach the
provider once:

1. ``claim`` the keys they need. Each key is a hit (a fresh stored value), owned by the caller
   (nobody else is fetching it), or already being fetched by another thread.
2. Fetch the owned keys and ``resolve`` each one. Only a value the caller marks as storable
   is kept; a failure is handed to waiting threads but never stored.
3. ``wait`` for the keys another thread owns.
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Hashable, Iterable
from dataclasses import dataclass, field


@dataclass
class Flight:
    """One fetch in progress. Its result reaches every thread waiting for the key."""

    done: threading.Event = field(default_factory=threading.Event)
    result: object = None


@dataclass(frozen=True)
class Claim:
    hits: dict[Hashable, object]
    owned: dict[Hashable, Flight]
    waiting: dict[Hashable, Flight]


class TtlCache:
    def __init__(
        self,
        ttl_seconds: float,
        max_entries: int,
        *,
        clock: Callable[[], float] = time.monotonic,
    ):
        if ttl_seconds <= 0 or max_entries <= 0:
            raise ValueError("A cache needs a positive lifetime and size; leave it out instead.")
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries
        self._clock = clock
        # Least recently used first. Each value is (expires_at, value).
        self._entries: OrderedDict[Hashable, tuple[float, object]] = OrderedDict()
        self._flights: dict[Hashable, Flight] = {}
        self._lock = threading.Lock()

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    def claim(self, keys: Iterable[Hashable]) -> Claim:
        """Sort each distinct key into hit, owned or waiting. Never blocks."""
        hits: dict[Hashable, object] = {}
        owned: dict[Hashable, Flight] = {}
        waiting: dict[Hashable, Flight] = {}
        with self._lock:
            now = self._clock()
            for key in dict.fromkeys(keys):
                entry = self._entries.get(key)
                if entry is not None:
                    if entry[0] > now:
                        self._entries.move_to_end(key)
                        hits[key] = entry[1]
                        continue
                    del self._entries[key]
                flight = self._flights.get(key)
                if flight is not None:
                    waiting[key] = flight
                else:
                    owned[key] = self._flights[key] = Flight()
        return Claim(hits, owned, waiting)

    def resolve(self, key: Hashable, flight: Flight, value: object, *, store: bool) -> None:
        """Finish an owned fetch. ``store`` is False for anything that is not a valid result."""
        with self._lock:
            if self._flights.get(key) is flight:
                del self._flights[key]
            if store:
                self._store(key, value)
        flight.result = value
        flight.done.set()

    def abandon(self, owned: dict[Hashable, Flight], value: object) -> None:
        """Release owned keys that were never resolved, so no thread waits forever."""
        for key, flight in owned.items():
            if not flight.done.is_set():
                self.resolve(key, flight, value, store=False)

    def _store(self, key: Hashable, value: object) -> None:
        now = self._clock()
        self._entries[key] = (now + self.ttl_seconds, value)
        self._entries.move_to_end(key)
        if len(self._entries) > self.max_entries:
            for stale in [k for k, (expires, _) in self._entries.items() if expires <= now]:
                del self._entries[stale]
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)
