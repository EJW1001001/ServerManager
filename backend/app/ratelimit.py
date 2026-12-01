"""Tiny in-memory rate limiter for authentication endpoints (single process)."""
import threading
import time
from collections import defaultdict, deque

from fastapi import HTTPException


class FailureLimiter:
    def __init__(self, max_failures: int = 10, window_seconds: int = 900):
        self.max_failures = max_failures
        self.window = window_seconds
        self._failures: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> deque:
        q = self._failures[key]
        while q and now - q[0] > self.window:
            q.popleft()
        return q

    def check(self, key: str) -> None:
        with self._lock:
            if len(self._prune(key, time.monotonic())) >= self.max_failures:
                raise HTTPException(status_code=429, detail="Demasiados intentos fallidos. Intente más tarde.")

    def fail(self, key: str) -> None:
        with self._lock:
            self._prune(key, time.monotonic()).append(time.monotonic())

    def reset(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)


login_limiter = FailureLimiter()
verify_limiter = FailureLimiter(max_failures=30)
