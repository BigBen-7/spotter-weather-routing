"""Every failure leaves the API as {"error": {code, message, details}}."""

from __future__ import annotations

import logging
import math

from django.http import JsonResponse
from rest_framework import exceptions
from rest_framework.response import Response
from rest_framework.views import exception_handler

from ..providers.errors import ProviderError
from ..services.errors import AnalysisError

logger = logging.getLogger(__name__)


def _body(code: str, message: str, details: dict | None = None) -> dict:
    return {"error": {"code": code, "message": message, "details": details or {}}}


def api_exception_handler(exc, context):
    if isinstance(exc, ProviderError):
        details: dict = {"provider": exc.provider}
        seconds = getattr(exc, "retry_after_seconds", None)
        if seconds is not None:
            details["retry_after_seconds"] = max(1, math.ceil(seconds))
        response = Response(_body(exc.code, exc.message, details), status=exc.status_code)
        if "retry_after_seconds" in details:
            response["Retry-After"] = str(details["retry_after_seconds"])
        return response
    if isinstance(exc, AnalysisError):
        return Response(_body(exc.code, exc.message, exc.details), status=exc.status_code)

    response = exception_handler(exc, context)
    if response is None:
        logger.exception("unhandled error")
        return Response(_body("internal_error", "Something went wrong."), status=500)

    if isinstance(exc, exceptions.ValidationError):
        response.data = _body(
            "validation_error", "Some inputs are invalid.", {"fields": response.data}
        )
    elif isinstance(exc, exceptions.Throttled):
        # DRF has already set the Retry-After header.
        seconds = None if exc.wait is None else math.ceil(exc.wait)
        response.data = _body(
            "rate_limited",
            "Too many route analyses from your address. Please wait and try again.",
            {"retry_after_seconds": seconds},
        )
    elif isinstance(exc, exceptions.APIException):
        code = "invalid_json" if isinstance(exc, exceptions.ParseError) else exc.default_code
        response.data = _body(code, str(exc.detail))
    else:
        response.data = _body("not_found", "Not found.")
    return response


def not_found(request, exception=None):
    return JsonResponse(_body("not_found", "Not found."), status=404)


def server_error(request):
    return JsonResponse(_body("internal_error", "Something went wrong."), status=500)


def bad_request(request, exception=None):
    return JsonResponse(_body("bad_request", "Bad request."), status=400)
