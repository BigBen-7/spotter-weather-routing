"""Approved geographic scope."""

from __future__ import annotations

CONTIGUOUS_US_STATES = frozenset(
    "AL AZ AR CA CO CT DE DC FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV "
    "NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split()
)

# ISO 3166-1 alpha-3. Canada is permitted as disclosed transit; Mexico is not.
HOME_COUNTRY = "USA"
APPROVED_COUNTRIES = frozenset({"USA", "CAN"})


def in_contiguous_us(country_code: str | None, state_code: str | None) -> bool:
    return country_code == "US" and state_code in CONTIGUOUS_US_STATES
