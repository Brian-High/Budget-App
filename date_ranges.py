#!/usr/bin/env python3
"""Date-range presets and parsing for spending plots."""

from __future__ import annotations

import argparse
import calendar
from dataclasses import dataclass
from datetime import date, datetime, timedelta


PRESETS = {
    "last_month": "Previous full calendar month",
    "last_3_months": "From the 1st of the month two months ago through today",
    "ytd": "January 1 of this year through today",
    "last_year": "Full previous calendar year",
    "all": "No date filter (entire dataset)",
}


@dataclass(frozen=True)
class DateRange:
    """Inclusive start/end dates. None means open-ended on that side."""

    start: date | None
    end: date | None
    label: str

    def contains(self, d: date) -> bool:
        if self.start is not None and d < self.start:
            return False
        if self.end is not None and d > self.end:
            return False
        return True

    def contains_iso(self, iso_date: str) -> bool:
        """Check a YYYY-MM-DD string."""
        return self.contains(date.fromisoformat(iso_date[:10]))


def _shift_month(year: int, month: int, delta: int) -> tuple[int, int]:
    """Shift calendar month by delta (can be negative)."""
    idx = year * 12 + (month - 1) + delta
    return idx // 12, idx % 12 + 1


def _month_end(year: int, month: int) -> date:
    return date(year, month, calendar.monthrange(year, month)[1])


def resolve_preset(name: str, today: date | None = None) -> DateRange:
    today = today or date.today()
    key = name.strip().lower().replace("-", "_").replace(" ", "_")

    if key in ("all", "everything"):
        return DateRange(None, None, "all time")

    if key in ("last_month", "prev_month", "previous_month"):
        y, m = _shift_month(today.year, today.month, -1)
        start = date(y, m, 1)
        end = _month_end(y, m)
        return DateRange(start, end, "last month")

    if key in ("last_3_months", "last3months", "last_3_month"):
        y, m = _shift_month(today.year, today.month, -2)
        start = date(y, m, 1)
        return DateRange(start, today, "last 3 months")

    if key in ("ytd", "year_to_date"):
        start = date(today.year, 1, 1)
        return DateRange(start, today, "year to date")

    if key in ("last_year", "previous_year", "prev_year"):
        y = today.year - 1
        return DateRange(date(y, 1, 1), date(y, 12, 31), "last year")

    known = ", ".join(sorted(PRESETS))
    raise ValueError(f"Unknown date range preset {name!r}. Choose one of: {known}")


def parse_date_arg(value: str) -> date:
    value = value.strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y", "%Y-%m"):
        try:
            dt = datetime.strptime(value, fmt)
            if fmt == "%Y-%m":
                return date(dt.year, dt.month, 1)
            return dt.date()
        except ValueError:
            continue
    raise ValueError(
        f"Unrecognized date {value!r}. Use YYYY-MM-DD (or YYYY-MM / MM/DD/YYYY)."
    )


def resolve_date_range(
    *,
    preset: str | None = None,
    start: str | date | None = None,
    end: str | date | None = None,
    today: date | None = None,
) -> DateRange:
    """Resolve CLI-style range args into an inclusive DateRange.

    Priority:
      1. preset (if not all / empty)
      2. explicit start and/or end
      3. all time
    """
    today = today or date.today()

    if preset:
        rng = resolve_preset(preset, today=today)
        # Allow narrowing a preset with explicit bounds? Keep simple: preset wins.
        if preset.strip().lower() not in ("all", "everything"):
            return rng

    start_d: date | None
    end_d: date | None
    if isinstance(start, date) or start is None:
        start_d = start
    else:
        start_d = parse_date_arg(start)
    if isinstance(end, date) or end is None:
        end_d = end
    else:
        end_d = parse_date_arg(end)
        # YYYY-MM alone means through end of that month
        if isinstance(end, str) and len(end.strip()) == 7 and end.strip()[4] == "-":
            end_d = _month_end(end_d.year, end_d.month)

    if start_d is None and end_d is None:
        return DateRange(None, None, "all time")

    if start_d is not None and end_d is not None and start_d > end_d:
        raise ValueError(f"Start date {start_d} is after end date {end_d}")

    if start_d and end_d:
        label = f"{start_d.isoformat()} – {end_d.isoformat()}"
    elif start_d:
        label = f"from {start_d.isoformat()}"
    else:
        label = f"through {end_d.isoformat()}"
    return DateRange(start_d, end_d, label)


def add_date_range_arguments(parser: argparse.ArgumentParser) -> None:
    """Attach --range / --from / --to to a plot CLI."""
    parser.add_argument(
        "--range",
        dest="range_preset",
        choices=sorted(PRESETS.keys()),
        default=None,
        help=(
            "Built-in date range: last_month, last_3_months, ytd, last_year, all. "
            + "; ".join(f"{k}={v}" for k, v in PRESETS.items())
        ),
    )
    parser.add_argument(
        "--from",
        dest="date_from",
        metavar="DATE",
        default=None,
        help="Start date inclusive (YYYY-MM-DD). Ignored if --range is set (except all).",
    )
    parser.add_argument(
        "--to",
        dest="date_to",
        metavar="DATE",
        default=None,
        help="End date inclusive (YYYY-MM-DD). Ignored if --range is set (except all).",
    )


def range_from_args(args: argparse.Namespace, today: date | None = None) -> DateRange:
    return resolve_date_range(
        preset=getattr(args, "range_preset", None),
        start=getattr(args, "date_from", None),
        end=getattr(args, "date_to", None),
        today=today,
    )
