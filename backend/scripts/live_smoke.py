"""One real analysis against TomTom and Open-Meteo. Needs TOMTOM_API_KEY.

Usage (from backend/):  python scripts/live_smoke.py ["Origin" "Destination"]
Prints only route facts, never credentials.
"""

import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
os.environ.setdefault("DJANGO_DEBUG", "true")

import django

django.setup()

from spotter.api import dependencies
from spotter.providers.errors import ProviderError
from spotter.services.analysis import AnalysisInput, analyse
from spotter.services.errors import AnalysisError


def main() -> int:
    if not os.environ.get("TOMTOM_API_KEY"):
        print("TOMTOM_API_KEY is not set; nothing was checked.")
        return 2
    origin, destination = sys.argv[1:3] if len(sys.argv) >= 3 else ("Denver, CO", "Omaha, NE")
    tomorrow = datetime.now(ZoneInfo("America/Denver")) + timedelta(days=1)
    request = AnalysisInput(
        origin=origin,
        destination=destination,
        departure_local=tomorrow.replace(hour=8, minute=0, second=0, microsecond=0, tzinfo=None),
        cargo_weight_lb=35_000,
        interval_miles=25,
    )
    try:
        result = analyse(request, dependencies.tomtom_client(), dependencies.openmeteo_client())
    except (ProviderError, AnalysisError) as exc:
        print(f"FAILED: {exc.code}: {exc.message}")
        return 1

    print(f"{result['origin']['address']} -> {result['destination']['address']}")
    print(f"departure {result['departure']['local']} ({result['departure']['time_zone']})")
    for route in result["routes"]:
        last = route["checkpoints"][-1]
        drift = None
        if last["elapsed_seconds"] is not None:
            drift = last["elapsed_seconds"] - route["travel_time_seconds"]
        print(
            f"{route['id']}: {route['distance_miles']:.1f} mi, "
            f"{route['travel_time_seconds'] / 3600:.2f} h, "
            f"{len(route['checkpoints'])} checkpoints, "
            f"{route['status']}, countries {route['countries']}, "
            f"destination ETA drift {drift} s, "
            f"reasons {[r['code'] for r in route['exclusion_reasons']]}"
        )
    print(
        "recommendation:", result["recommendation"]["label"], result["recommendation"]["route_id"]
    )
    print("warnings:", [w["code"] for w in result["warnings"]])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
