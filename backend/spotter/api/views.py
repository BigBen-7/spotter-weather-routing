"""HTTP layer only: validate, call the service, return the result."""

from __future__ import annotations

from django.conf import settings
from rest_framework.response import Response
from rest_framework.views import APIView

from ..services.analysis import AnalysisInput, analyse
from . import dependencies
from .serializers import AnalysisRequestSerializer
from .throttling import RouteAnalysisThrottle


class HealthView(APIView):
    """Liveness only: it never calls a provider."""

    def get(self, request):
        return Response({"status": "ok", "routing_configured": bool(settings.TOMTOM_API_KEY)})


class RouteAnalysisView(APIView):
    throttle_classes = [RouteAnalysisThrottle]

    def post(self, request):
        serializer = AnalysisRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        result = analyse(
            AnalysisInput(
                origin=values["origin"],
                destination=values["destination"],
                departure_local=values["departure_time"],
                departure_fold=values.get("departure_time_fold"),
                cargo_weight_lb=values["cargo_weight_lb"],
                interval_miles=values["checkpoint_interval_miles"],
            ),
            dependencies.tomtom_client(),
            dependencies.openmeteo_client(),
        )
        return Response(result)
