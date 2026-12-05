"""Validation of the analysis request at the system boundary."""

from __future__ import annotations

import math
import re
from datetime import datetime

from rest_framework import serializers

from ..domain.checkpoints import ALLOWED_INTERVALS_MILES, DEFAULT_INTERVAL_MILES

_LOCAL_TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?")


class LocalDateTimeField(serializers.Field):
    """Wall-clock time at the origin: no offset or zone allowed."""

    default_error_messages = {
        "invalid": "Use a local date and time like 2026-03-01T08:30, without a time zone."
    }

    def to_internal_value(self, data):
        if not isinstance(data, str) or not _LOCAL_TIME.fullmatch(data):
            self.fail("invalid")
        try:
            return datetime.fromisoformat(data)
        except ValueError:
            self.fail("invalid")


class CargoWeightField(serializers.Field):
    default_error_messages = {
        "invalid": "Cargo weight must be a number of pounds.",
        "negative": "Cargo weight cannot be negative.",
    }

    def to_internal_value(self, data):
        if isinstance(data, bool) or not isinstance(data, (int, float, str)):
            self.fail("invalid")
        try:
            value = float(data)
        except (ValueError, OverflowError):
            self.fail("invalid")
        if not math.isfinite(value):
            self.fail("invalid")
        if value < 0:
            self.fail("negative")
        return value


class IntervalField(serializers.Field):
    default_error_messages = {"invalid": "Checkpoint interval must be 10, 25 or 50 miles."}

    def to_internal_value(self, data):
        if isinstance(data, bool) or str(data) not in {str(v) for v in ALLOWED_INTERVALS_MILES}:
            self.fail("invalid")
        return int(data)


class AnalysisRequestSerializer(serializers.Serializer):
    origin = serializers.CharField(max_length=200)
    destination = serializers.CharField(max_length=200)
    departure_time = LocalDateTimeField()
    departure_time_fold = serializers.ChoiceField(
        choices=("earlier", "later"), required=False, allow_null=True
    )
    cargo_weight_lb = CargoWeightField()
    checkpoint_interval_miles = IntervalField(required=False, default=DEFAULT_INTERVAL_MILES)
