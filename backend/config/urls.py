from django.urls import include, path

urlpatterns = [path("api/v1/", include("spotter.api.urls"))]

handler400 = "spotter.api.errors.bad_request"
handler404 = "spotter.api.errors.not_found"
handler500 = "spotter.api.errors.server_error"
