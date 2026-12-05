from django.urls import path

from .views import HealthView, RouteAnalysisView

urlpatterns = [
    path("health", HealthView.as_view(), name="health"),
    path("route-analyses", RouteAnalysisView.as_view(), name="route-analyses"),
]
