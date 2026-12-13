"""Bound spend on the public, single-worker demo question endpoint."""
from collections import deque
from contextlib import contextmanager
from threading import Lock
from time import monotonic


class QuestionBudgetExceeded(Exception):
    pass


class QuestionBudget:
    def __init__(self, *, minute=6, day=60, simultaneous=2, clock=monotonic):
        self.minute, self.day, self.simultaneous = minute, day, simultaneous
        self.clock, self.lock = clock, Lock()
        self.requests, self.active = deque(), 0

    @contextmanager
    def slot(self):
        with self.lock:
            now = self.clock()
            while self.requests and self.requests[0] <= now - 86400:
                self.requests.popleft()
            if (len(self.requests) >= self.day or self.active >= self.simultaneous
                    or sum(t > now - 60 for t in self.requests) >= self.minute):
                raise QuestionBudgetExceeded
            self.requests.append(now)
            self.active += 1
        try:
            yield
        finally:
            with self.lock:
                self.active -= 1


budget = QuestionBudget()
