"""Request-level failures raised while orchestrating an analysis."""

from __future__ import annotations


class AnalysisError(Exception):
    status_code = 422

    def __init__(self, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}
