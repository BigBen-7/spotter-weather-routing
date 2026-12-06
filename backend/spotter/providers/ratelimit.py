"""In-process sliding-window pacing for provider quotas."""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable, Sequence


class SlidingWindowLimiter:
    """Enforces several (limit, window_seconds) budgets at once.

    The state lives in one process, so the service runs a single worker
    process with threads. It resets on restart.
    """

    def __init__(
        self,
        budgets: Sequence[tuple[float, float]],
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.budgets = tuple(budgets)
        self._clock = clock
        self._sleep = sleep
        self._events: deque[tuple[float, float]] = deque()
        self._lock = threading.Lock()
        self._cooldown_until = float("-inf")

    def start_cooldown(self, seconds: float) -> None:
        """Stop callers using the provider for a while, after it said its limit was reached."""
        with self._lock:
            self._cooldown_until = max(self._cooldown_until, self._clock() + seconds)

    def cooldown_remaining(self) -> float:
        with self._lock:
            return max(0.0, self._cooldown_until - self._clock())

    def _wait_needed(self, cost: float, now: float) -> float:
        longest = max(window for _, window in self.budgets)
        while self._events and self._events[0][0] <= now - longest:
            self._events.popleft()
        wait = 0.0
        for limit, window in self.budgets:
            recent = [(t, c) for t, c in self._events if t > now - window]
            excess = sum(c for _, c in recent) + cost - limit
            for t, c in recent:
                if excess <= 0:
                    break
                excess -= c
                wait = max(wait, t + window - now)
            if excess > 0:
                return float("inf")
        return wait

    def acquire(self, cost: float, max_wait_s: float) -> bool:
        """Reserve ``cost`` calls, waiting if needed. False if it cannot fit."""
        deadline = self._clock() + max_wait_s
        while True:
            with self._lock:
                now = self._clock()
                wait = self._wait_needed(cost, now)
                if wait <= 0:
                    self._events.append((now, cost))
                    return True
            if now + wait > deadline:
                return False
            self._sleep(wait)
