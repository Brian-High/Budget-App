"""Repeating payments: the same payee, the same amount, the same time of month.

Mirrors ``web/js/repeating.js``. The edit sheet can file one charge, or every
charge from a merchant. Neither answers the common case. Rent paid through Venmo
every month is one payment out of two dozen Venmo sends, so "every charge from
Venmo" is wrong, and "this charge" has to be said again every month.

A series is that middle answer: one payee, one amount, one day of the month.
Detection only ever *proposes* a series — nothing is applied until the visitor
taps it — and the rule it saves is declarative (payee, amount range, day
window), so it applies to a future upload before there are three months to
detect anything from.

Two tolerances, on purpose:

  - Detection is tight ($5 or 3%). A gas station visited every month with a
    different total is not a bill, and a series that lists it is noise.
  - The rule it saves is wider ($10 or 5%), so next month's rent going up a
    little still lands in the category the visitor chose.
"""

from __future__ import annotations

import calendar
import re
from typing import Callable, Iterable

MONTHLY = "monthly"
BIWEEKLY = "biweekly"
ANNUAL = "annual"
CADENCES = (MONTHLY, BIWEEKLY, ANNUAL)

#: How far from its usual day a payment may land: a weekend, a bank holiday.
DAY_WINDOW = 4

#: The same amount, for detection: $5 or 3%, whichever is wider.
SPREAD_SLACK = 5.0
SPREAD_RATE = 0.03

#: The same amount, for a saved rule: $10 or 5%, whichever is wider.
RULE_SLACK = 10.0
RULE_RATE = 0.05

#: Three months is the fewest that reads as a habit.
MIN_MONTHS = 3
MIN_BIWEEKLY = 4
MIN_ANNUAL = 2

#: Months present out of the months spanned. Gaps happen; a drought does not.
CONSECUTIVE_RATIO = 0.7

#: Months where the series charge is the only one of its size, out of its
#: months. A bill happens once a month; a shop you visit four times does not.
DISTINCT_RATIO = 0.7

#: Of the months with a charge near the series' day, the share the series
#: covers. A bill is the charge that comes back; a shop's is a different one.
DAY_COVERAGE = 0.6

#: A series worth a line in the list: about $20 a month over the year.
MIN_SHOWN_TOTAL = 240.0
MIN_SHOWN_AMOUNT = 15.0

#: Which way the money goes. A repayment is a series coming *in*.
OUTGOING = "out"
INCOMING = "in"

#: The shares a repayment of a bill plausibly is: all of it, or a split.
REPAYMENT_SHARES = (1, 2, 3, 4)

#: How close a suggested repayment has to land to the bill it splits.
SUGGESTION_DAYS = 10
SUGGESTION_TOLERANCE = 0.15


# --------------------------------------------------------------------------
# the payee
# --------------------------------------------------------------------------

#: Names that mean the same shop across exports and processors.
MERCHANT_ALIASES = {
    "AMZN MKTP": "AMAZON",
    "AMZN MKTP US": "AMAZON",
    "AMAZON MKTP": "AMAZON",
    "AMAZON.COM": "AMAZON",
    "AMAZON MARKETPLACE": "AMAZON",
    "WHOLEFDS": "WHOLE FOODS",
    "WHOLEFDS MKT": "WHOLE FOODS",
    "WHOLE FOODS MARKET": "WHOLE FOODS",
    "TRADER JOE'S": "TRADER JOE'S",
}

#: Wallets, where the payee is the wallet and the recipient is the detail.
#:
#: A bank writes the same Venmo send five ways — "VENMO PAYMENT TO MARCUS L",
#: "VENMO *MARCUS", "VENMO PAYMENT 8812" — and the person on the other end is
#: not a merchant. Filing them under one name is what makes "every charge from
#: Venmo" mean something, and it is exactly the case a series rule fixes: the
#: rent is one Venmo payment among many.
WALLETS = ("VENMO", "ZELLE", "CASH APP", "CASHAPP")

_PROCESSOR_PREFIX = re.compile(r"\b(TST\*|SQ ?\*|PAYPAL ?\*|SP ?\*|PP\*)\s*")
_STORE_NUMBER = re.compile(r"#\s*\d+")
_LONG_DIGITS = re.compile(r"[\d\-\s]{7,}")
_SHORT_DIGITS = re.compile(r"\b\d{2,}\b")
_CODE = re.compile(r"\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{5,}\b")
_PUNCTUATION = re.compile(r"[^A-Z0-9&'.\- ]+")
_SPACES = re.compile(r"\s+")


def _long_digits(run: re.Match) -> str:
    return " " if len(re.sub(r"\D", "", run.group(0))) >= 7 else run.group(0)


def merchant_key(description: str | None) -> str:
    """The merchant a description belongs to.

    Bank descriptions carry a store number, a card-processor prefix and a
    trailing phone number, all of which change between charges at the same
    shop. Stripping them is what lets one decision cover every charge from a
    merchant rather than one store number out of five.
    """
    text = str(description or "").upper()
    text = _PROCESSOR_PREFIX.sub(" ", text)
    text = _STORE_NUMBER.sub(" ", text)
    text = _LONG_DIGITS.sub(_long_digits, text)
    text = _SHORT_DIGITS.sub(" ", text)
    text = _CODE.sub(" ", text)
    text = _PUNCTUATION.sub(" ", text)
    text = _SPACES.sub(" ", text).strip()
    cleaned = re.sub(r"^(US|USA)\b\s*|\s*\b(US|USA)$", "", text).strip()
    key = cleaned or text
    for wallet in WALLETS:
        name = "CASH APP" if wallet == "CASHAPP" else wallet
        if key == name or key.startswith(name + " "):
            return name
    return MERCHANT_ALIASES.get(key, key)


def merchant_name(description: str | None) -> str:
    """A readable merchant name for the UI, from a raw description."""
    key = merchant_key(description)
    if not key:
        return str(description or "").strip()[:60] or "Unknown merchant"
    name = re.sub(r"\b[a-z]", lambda m: m.group(0).upper(), key.lower())
    return re.sub(r"\b(Usa|Us|Inc|Llc)\b", lambda m: m.group(0).upper(), name)


_COUNTERPARTY = re.compile(r"\b(?:PAYMENT\s+)?(?:TO|FROM)\s+([A-Z][A-Z'.\- ]{1,40})$")


def counterparty_name(description: str | None) -> str:
    """The person on the other end of a wallet send, when the bank names them.

    A wallet collapses to one payee on purpose — that is what makes "every
    charge from Venmo" mean anything — but a repayment list that says "Venmo"
    three times is not readable. The bank writes the name after "TO" or "FROM",
    so this pulls it back out for display only; nothing is keyed on it.
    """
    text = _SPACES.sub(" ", str(description or "").upper()).strip()
    match = _COUNTERPARTY.search(text)
    if not match:
        return ""
    raw = _SPACES.sub(" ", match.group(1)).strip()
    if len(raw) < 2:
        return ""
    name = re.sub(r"\b[a-z]", lambda m: m.group(0).upper(), raw.lower())
    return re.sub(r"\b([A-Z])\.", lambda m: m.group(1) + ".", name)


# --------------------------------------------------------------------------
# dates
# --------------------------------------------------------------------------

_ISO_DAY = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def _iso(value) -> str:
    text = str(value or "").strip()[:10]
    return text if _ISO_DAY.match(text) else ""


def day_of_month(value) -> int:
    text = _iso(value)
    return int(text[8:10]) if text else 0


def last_day_of_month(value) -> int:
    text = _iso(value)
    if not text:
        return 31
    return calendar.monthrange(int(text[0:4]), int(text[5:7]))[1]


def month_key(value) -> str:
    text = _iso(value)
    return text[:7] if text else ""


def month_index(value) -> int | None:
    text = _iso(value)
    return int(text[0:4]) * 12 + int(text[5:7]) - 1 if text else None


def _days_between(a, b) -> float:
    from datetime import date

    try:
        left = date.fromisoformat(_iso(a))
        right = date.fromisoformat(_iso(b))
    except ValueError:
        return float("inf")
    return (right - left).days


def day_offset(value, day: int) -> float:
    """How far a charge landed from the day its series usually falls on.

    A payment due on the 31st posts on the 28th in February, so the day is
    clamped to the month's length before the distance is taken. A weekend shifts
    a payment by a day or two, which is what the window is for.
    """
    actual = day_of_month(value)
    if not actual or not day:
        return float("inf")
    return abs(actual - min(day, last_day_of_month(value)))


def day_matches(value, day: int, window: int = DAY_WINDOW) -> bool:
    if not day:
        return True
    return day_offset(value, day) <= window


# --------------------------------------------------------------------------
# amounts
# --------------------------------------------------------------------------


def spread_slack(amount: float) -> float:
    return max(SPREAD_SLACK, abs(float(amount or 0)) * SPREAD_RATE)


def rule_slack(amount: float) -> float:
    return max(RULE_SLACK, abs(float(amount or 0)) * RULE_RATE)


def _median(values: Iterable[float]) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return float(ordered[mid])
    return (ordered[mid - 1] + ordered[mid]) / 2.0


# --------------------------------------------------------------------------
# detection
# --------------------------------------------------------------------------


class _Entry:
    __slots__ = ("row", "date", "amount")

    def __init__(self, row: dict, date: str, amount: float) -> None:
        self.row = row
        self.date = date
        self.amount = amount


def _cluster_amounts(entries: list[_Entry]) -> list[dict]:
    """Group one payee's charges into amount bands.

    Ascending, and a band only takes a charge while its whole width stays inside
    the tolerance: chaining would let $45, $52 and $59 all read as one amount.
    """
    ordered = sorted(entries, key=lambda entry: (entry.amount, entry.date))
    clusters: list[dict] = []
    for entry in ordered:
        placed = None
        for cluster in clusters:
            low = min(cluster["low"], entry.amount)
            high = max(cluster["high"], entry.amount)
            if high - low <= spread_slack((low + high) / 2):
                placed = cluster
                break
        if placed is not None:
            placed["entries"].append(entry)
            placed["low"] = min(placed["low"], entry.amount)
            placed["high"] = max(placed["high"], entry.amount)
        else:
            clusters.append({"low": entry.amount, "high": entry.amount, "entries": [entry]})
    return clusters


def _monthly_fit(entries: list[_Entry]) -> dict | None:
    """The day of the month that fits the most months, and the charges that fit."""
    best = None
    for day in range(1, 32):
        per_month: dict[str, dict] = {}
        for entry in entries:
            offset = day_offset(entry.date, day)
            if offset > DAY_WINDOW:
                continue
            key = month_key(entry.date)
            seen = per_month.get(key)
            if seen is None or offset < seen["offset"]:
                per_month[key] = {"entry": entry, "offset": offset}
        if len(per_month) < MIN_MONTHS:
            continue
        months = sorted(per_month)
        span = month_index(f"{months[-1]}-01") - month_index(f"{months[0]}-01")
        if len(months) < CONSECUTIVE_RATIO * (span + 1):
            continue
        chosen = [per_month[month]["entry"] for month in months]
        total_offset = sum(value["offset"] for value in per_month.values())
        fit = {
            "cadence": MONTHLY,
            "day": day,
            "entries": chosen,
            "months": months,
            "span": span,
            "total_offset": total_offset,
        }
        if (
            best is None
            or len(fit["months"]) > len(best["months"])
            or (len(fit["months"]) == len(best["months"]) and fit["total_offset"] < best["total_offset"])
            or (
                len(fit["months"]) == len(best["months"])
                and fit["total_offset"] == best["total_offset"]
                and fit["day"] < best["day"]
            )
        ):
            best = fit
    return best


def _unique_in_month(entry: _Entry, entries: list[_Entry]) -> bool:
    """Is one charge the only one of its size in its month?

    This is what tells a bill from a shop. A grocery store visited four times a
    month has four amounts close enough to band together, and one of them happens
    to fall near the same day each month — but the *same* charge does not come
    back, a different one does. A bill comes once, and nothing else from that
    payee in that month is within the tolerance of it.
    """
    month = month_key(entry.date)
    for other in entries:
        if other is entry or month_key(other.date) != month:
            continue
        if abs(other.amount - entry.amount) <= spread_slack(entry.amount):
            return False
    return True


def _distinct_months(fit: dict, entries: list[_Entry]) -> int:
    return sum(1 for entry in fit["entries"] if _unique_in_month(entry, entries))


def _day_coverage(fit: dict, entries: list[_Entry]) -> float:
    """How many of the months with a charge near the series' day it covers.

    This is what separates a bill from a shop whose totals drift. A grocery
    visited on the 24th every month has a charge near the day in all twelve
    months, but the amount never comes back, so a band of four months covers a
    third of them and is not a bill. Rent has a charge near the 2nd in every
    month and the series covers all of them.

    A month with no charge near the day at all is silence, not a contradiction:
    a subscription that started in July is still a subscription.
    """
    if not fit["day"]:
        return 1.0
    months = set()
    for entry in entries:
        if day_offset(entry.date, fit["day"]) <= DAY_WINDOW:
            months.add(month_key(entry.date))
    if not months:
        return 1.0
    covered = sum(1 for month in months if month in fit["months"])
    return covered / len(months)


def _biweekly_fit(entries: list[_Entry]) -> dict | None:
    """The longest run of charges about two weeks apart."""
    ordered = sorted(entries, key=lambda entry: entry.date)
    if not ordered:
        return None
    best: list[_Entry] = []
    run: list[_Entry] = [ordered[0]]
    for index in range(1, len(ordered)):
        gap = _days_between(ordered[index - 1].date, ordered[index].date)
        if 12 <= gap <= 17:
            run.append(ordered[index])
        else:
            if len(run) > len(best):
                best = run
            run = [ordered[index]]
    if len(run) > len(best):
        best = run
    if len(best) < MIN_BIWEEKLY:
        return None
    return {
        "cadence": BIWEEKLY,
        "day": 0,
        "entries": best,
        "months": sorted({month_key(entry.date) for entry in best}),
        "span": 0,
        "total_offset": 0,
    }


def _annual_fit(entries: list[_Entry]) -> dict | None:
    """The same month, once a year."""
    by_month: dict[str, list[_Entry]] = {}
    for entry in entries:
        by_month.setdefault(entry.date[5:7], []).append(entry)
    best = None
    for group in by_month.values():
        by_year: dict[str, list[_Entry]] = {}
        for entry in group:
            by_year.setdefault(entry.date[0:4], []).append(entry)
        chosen = [by_year[year][0] for year in sorted(by_year)]
        if len(chosen) < MIN_ANNUAL:
            continue
        day = day_of_month(chosen[0].date)
        kept = [entry for entry in chosen if day_offset(entry.date, day) <= DAY_WINDOW]
        if len(kept) < MIN_ANNUAL:
            continue
        span = int(kept[-1].date[0:4]) - int(kept[0].date[0:4])
        if len(kept) < CONSECUTIVE_RATIO * (span + 1):
            continue
        if best is None or len(kept) > len(best["entries"]):
            best = {
                "cadence": ANNUAL,
                "day": day,
                "entries": kept,
                "months": sorted({month_key(entry.date) for entry in kept}),
                "span": span,
                "total_offset": 0,
            }
    return best


def _series_id(payee_key: str, cadence: str, low: float, high: float, day: int) -> str:
    return f"{payee_key}|{cadence}|{round(low * 100)}|{round(high * 100)}|{day}"


def _make_series(payee_key: str, fit: dict, direction: str = OUTGOING) -> dict:
    amounts = sorted(entry.amount for entry in fit["entries"])
    typical = _median(amounts)
    amount_low = max(0.0, amounts[0] - rule_slack(amounts[0]))
    amount_high = amounts[-1] + rule_slack(amounts[-1])
    dates = sorted(entry.date for entry in fit["entries"])
    return {
        # The direction is part of the identity: a payee that both bills and pays
        # back is two series, and a rule for one must not answer for the other.
        "id": f"{direction}|{_series_id(payee_key, fit['cadence'], amount_low, amount_high, fit['day'])}",
        "payee_key": payee_key,
        "payee": merchant_name(payee_key),
        # The name the bank gave, for a list that would otherwise say "Venmo"
        # three times. Display only: nothing is keyed on it.
        "counterparty": counterparty_name(fit["entries"][0].row.get("description"))
        if direction == INCOMING
        else "",
        "cadence": fit["cadence"],
        "direction": direction,
        "amount": typical,
        "amount_low": amount_low,
        "amount_high": amount_high,
        "observed_low": amounts[0],
        "observed_high": amounts[-1],
        "day": fit["day"],
        "window": DAY_WINDOW,
        "count": len(fit["entries"]),
        "months": len(fit["months"]),
        "first": dates[0],
        "last": dates[-1],
        "tx_ids": [entry.row.get("tx_id") for entry in fit["entries"] if entry.row.get("tx_id")],
    }


def detect_series(rows, *, flow_for: Callable[[dict], dict | None] | None = None) -> list[dict]:
    """Every repeating series in the rows, largest first.

    ``flow_for`` is optional: pass the flow model and the rows are split by what
    they are. An outgoing series is a bill — spending, and not a transfer or a
    card payment with no statement. An incoming series is money arriving that is
    not a transfer or a refund: a roommate's Venmo, a shared bill paid back. Both
    are worth detecting, because a repayment comes back every month just as
    reliably as the rent does.

    Without ``flow_for`` the sign decides: an outflow is a bill, an inflow is
    money coming in.
    """
    by_payee: dict[tuple[str, str], list[_Entry]] = {}
    for row in rows or []:
        date = _iso(row.get("transaction_date") or row.get("date"))
        if not date:
            continue
        raw = float(row.get("amount") or 0)
        amount = abs(raw)
        if amount <= 0:
            continue
        if flow_for is not None:
            flow = flow_for(row)
            if not flow:
                continue
            if flow.get("kind") == "spending" and not flow.get("unmatched_payment"):
                direction = OUTGOING
            elif flow.get("kind") in ("income", "repayment"):
                direction = INCOMING
            else:
                continue
        else:
            direction = INCOMING if raw < 0 else OUTGOING
        key = merchant_key(row.get("description"))
        if not key:
            continue
        by_payee.setdefault((direction, key), []).append(_Entry(row, date, amount))

    out = []
    for (direction, key), entries in by_payee.items():
        for cluster in _cluster_amounts(entries):
            if len(cluster["entries"]) < MIN_MONTHS:
                continue
            # Whichever cadence explains the most charges wins. A fortnightly
            # paycheque also fits a monthly reading for three months running,
            # and three charges is the weaker answer.
            fits = [
                fit
                for fit in (
                    _monthly_fit(cluster["entries"]),
                    _biweekly_fit(cluster["entries"]),
                    _annual_fit(cluster["entries"]),
                )
                if fit is not None
            ]
            if not fits:
                continue
            fits.sort(key=lambda fit: -len(fit["entries"]))
            fit = fits[0]
            # A bill is the only charge of its size in its month, and it is the
            # charge that comes back on that day. Without both, a shop visited
            # four times a month reads as a bill: one visit lands near the same
            # day every month, and a band of four months out of twelve looks
            # regular.
            if fit["cadence"] == MONTHLY:
                if _distinct_months(fit, entries) < DISTINCT_RATIO * len(fit["months"]):
                    continue
                if _day_coverage(fit, entries) < DAY_COVERAGE:
                    continue
            out.append(_make_series(key, fit, direction))
    out.sort(key=lambda series: (-series["amount"], series["payee"]))
    return out


def row_direction(row) -> str:
    """Which way a row's money goes, for matching it to a series of that direction."""
    return INCOMING if float(row.get("amount") or 0) < 0 else OUTGOING


def series_for_row(series, row) -> dict | None:
    """The series a charge belongs to, if one of them covers it."""
    key = merchant_key(row.get("description"))
    amount = abs(float(row.get("amount") or 0))
    date = _iso(row.get("transaction_date") or row.get("date"))
    direction = row_direction(row)
    if not key or not date:
        return None
    for candidate in series or []:
        if candidate["payee_key"] != key:
            continue
        # A payee that both bills and pays back is two series. The direction is
        # what keeps a rule for the rent from answering for the repayment of it.
        if candidate.get("direction", OUTGOING) != direction:
            continue
        if amount < candidate["amount_low"] or amount > candidate["amount_high"]:
            continue
        if candidate["cadence"] != BIWEEKLY and not day_matches(date, candidate["day"], candidate["window"]):
            continue
        return candidate
    return None


# --------------------------------------------------------------------------
# the rule a series saves
# --------------------------------------------------------------------------


def series_rule_from(series: dict) -> dict | None:
    """The stored rule for a detected series: payee, amount range, day window."""
    if not series or not series.get("payee_key"):
        return None
    return {
        "id": series["id"],
        "payee": series["payee_key"],
        "direction": series.get("direction", OUTGOING),
        # The person the bank named, so a change line can say "Venmo from J Kim"
        # long after the charges it was read from are gone.
        "counterparty": series.get("counterparty", ""),
        "cadence": series["cadence"] if series["cadence"] in CADENCES else MONTHLY,
        "amount_cents": round(float(series["amount"]) * 100),
        "low_cents": round(float(series["amount_low"]) * 100),
        "high_cents": round(float(series["amount_high"]) * 100),
        "day": int(series.get("day") or 0),
        "window": int(series.get("window") or DAY_WINDOW),
    }


def series_rule_for(decisions, row) -> dict | None:
    """The saved rule that covers a charge, or None."""
    rules = (decisions or {}).get("series") or {}
    if not isinstance(rules, dict):
        return None
    key = merchant_key(row.get("description"))
    if not key:
        return None
    cents = round(abs(float(row.get("amount") or 0)) * 100)
    date = _iso(row.get("transaction_date") or row.get("date"))
    direction = row_direction(row)
    if not date:
        return None
    for rule_id, rule in rules.items():
        if not isinstance(rule, dict) or rule.get("payee") != key:
            continue
        if rule.get("direction", OUTGOING) != direction:
            continue
        if cents < int(rule.get("lowCents", rule.get("low_cents", 0))):
            continue
        if cents > int(rule.get("highCents", rule.get("high_cents", 0))):
            continue
        if rule.get("cadence") != BIWEEKLY and not day_matches(
            date, int(rule.get("day") or 0), int(rule.get("window") or DAY_WINDOW)
        ):
            continue
        return {"id": rule_id, **rule}
    return None


def saved_rule_id(decisions, series: dict) -> str:
    """The saved rule that already answers for a detected series, or ""."""
    rules = (decisions or {}).get("series") or {}
    for rule_id, rule in rules.items():
        if not isinstance(rule, dict) or rule.get("payee") != series.get("payee_key"):
            continue
        if rule.get("direction", OUTGOING) != series.get("direction", OUTGOING):
            continue
        if int(rule.get("lowCents", 0)) > round(series["amount_high"] * 100):
            continue
        if int(rule.get("highCents", 0)) < round(series["amount_low"] * 100):
            continue
        if rule.get("cadence") != BIWEEKLY and not day_matches(
            series["first"], int(rule.get("day") or 0), int(rule.get("window") or DAY_WINDOW)
        ):
            continue
        return rule_id
    return ""


# --------------------------------------------------------------------------
# the suggestion
# --------------------------------------------------------------------------


def repayment_suggestions(series) -> list[dict]:
    """An incoming series that looks like a split of an outgoing one.

    This is the owner's own situation: he pays the whole rent and his roommates
    pay him back. The rent leaves on the 2nd at $1,850 and the Venmo arrives on
    the 3rd at $925 — half, a day later. When an incoming series is a simple
    fraction of a bill (half, a third, a quarter) and lands close to it, that is
    worth *offering*, never applying: the visitor may well be paying that money
    back out again, and only they know.

    Deliberately strict, because a wrong suggestion is worse than none: the share
    has to be exact within 15%, the day within ten, and the bill has to be worth
    more than the repayment.
    """
    items = list(series or [])
    bills = [entry for entry in items if entry.get("direction", OUTGOING) == OUTGOING]
    incoming = [entry for entry in items if entry.get("direction") == INCOMING]
    out = []
    for credit in incoming:
        best = None
        for bill in bills:
            if bill["amount"] <= credit["amount"]:
                continue
            ratio = bill["amount"] / credit["amount"]
            share = next(
                (
                    candidate
                    for candidate in REPAYMENT_SHARES
                    if abs(ratio - candidate) / candidate <= SUGGESTION_TOLERANCE
                ),
                None,
            )
            if not share:
                continue
            days = abs(day_of_month(credit["first"]) - (bill.get("day") or 0))
            if bill["cadence"] != BIWEEKLY and days > SUGGESTION_DAYS:
                continue
            # The closest fit wins: a bill this credit splits almost exactly beats
            # one it only roughly divides.
            miss = abs(ratio - share) / share
            if best is None or miss < best["miss"] or (miss == best["miss"] and days < best["days"]):
                best = {"series": credit, "bill": bill, "share": share, "days": days, "miss": miss}
        if best is not None:
            out.append(best)
    return out


# --------------------------------------------------------------------------
# wording
# --------------------------------------------------------------------------


def _money_whole(value: float) -> str:
    return f"${abs(float(value or 0)):,.0f}"


def _ordinal(n: int) -> str:
    rest = n % 100
    if 11 <= rest <= 13:
        return f"{n}th"
    if n % 10 == 1:
        return f"{n}st"
    if n % 10 == 2:
        return f"{n}nd"
    if n % 10 == 3:
        return f"{n}rd"
    return f"{n}th"


def day_label(day: int) -> str:
    """'the 1st', 'the 22nd', 'month end'."""
    return "month end" if day >= 29 else f"the {_ordinal(day)}"


def series_when(series: dict) -> str:
    """'about $1,850 · around the 2nd · 12 payments'."""
    if not series:
        return ""
    amount = f"about {_money_whole(series['amount'])}"
    if series["cadence"] == BIWEEKLY:
        when = "every two weeks"
    elif series["cadence"] == ANNUAL:
        when = "once a year"
    else:
        when = f"around {day_label(series['day'])}"
    count = f"{series['count']} payment{'s' if series['count'] != 1 else ''}"
    return f"{amount} · {when} · {count}"


def series_line(series: dict) -> str:
    """'Venmo · about $1,850 · around the 2nd · 12 payments'."""
    if not series:
        return ""
    # Money coming in reads "from" the person, because that is how a repayment
    # is said out loud: "Venmo from J Kim".
    if series.get("direction") == INCOMING and series.get("counterparty"):
        return f"{series['payee']} from {series['counterparty']} · {series_when(series)}"
    return f"{series['payee']} · {series_when(series)}"


def series_rule_label(series: dict) -> str:
    """'Venmo, about $1,850 around the 2nd' — for a toast or a change line."""
    if not series:
        return ""
    if series["cadence"] == BIWEEKLY:
        when = "every two weeks"
    elif series["cadence"] == ANNUAL:
        when = "once a year"
    else:
        when = f"around {day_label(series['day'])}"
    who = (
        f"{series['payee']} from {series['counterparty']}"
        if series.get("direction") == INCOMING and series.get("counterparty")
        else series["payee"]
    )
    return f"{who}, about {_money_whole(series['amount'])} {when}"


def share_label(share: int) -> str:
    """'half', 'a third', 'all' — how much of a bill a repayment covers."""
    return {1: "all", 2: "half", 3: "a third", 4: "a quarter"}.get(share, f"1/{share}")


def rule_label(rule: dict) -> str:
    """The same wording for a stored rule, which carries no count."""
    if not rule:
        return ""
    if rule.get("cadence") == BIWEEKLY:
        when = "every two weeks"
    elif rule.get("cadence") == ANNUAL:
        when = "once a year"
    else:
        when = f"around {day_label(int(rule.get('day') or 0))}"
    who = merchant_name(rule.get("payee"))
    if rule.get("direction") == INCOMING and rule.get("counterparty"):
        who = f"{who} from {rule['counterparty']}"
    amount = _money_whole(int(rule.get("amountCents", 0)) / 100)
    target = (
        f" → repayment for {rule['repaymentFor']}"
        if rule.get("flow") == "repayment" and rule.get("repaymentFor")
        else ""
    )
    return f"{who}, about {amount} {when}{target}"


def repayment_label(category) -> str:
    """'repayment for Rent' — what a repayment decision is, in three words."""
    name = str(category or "").strip()
    return f"repayment for {name}" if name else "a repayment"


def is_worth_showing(series: dict) -> bool:
    """Whether a series is worth a line in the list."""
    amount = float(series.get("amount") or 0)
    count = float(series.get("count") or 0)
    return amount >= MIN_SHOWN_AMOUNT and amount * count >= MIN_SHOWN_TOTAL


def list_series(series, decisions=None) -> list[dict]:
    """The series worth a line in "Repeating payments".

    Every bill is worth a line. Money *in* is not: a paycheque and a month of
    interest are repeating and neither is something to file, so listing them
    would bury the one line that matters. An incoming series earns a line only
    when it looks like a repayment of a bill, or when the visitor has already
    filed it as one.
    """
    suggested = {entry["series"]["id"] for entry in repayment_suggestions(series)}
    out = []
    for entry in series or []:
        if not is_worth_showing(entry):
            continue
        if entry.get("direction", OUTGOING) == OUTGOING:
            out.append(entry)
            continue
        rule_id = saved_rule_id(decisions, entry)
        rule = ((decisions or {}).get("series") or {}).get(rule_id) if rule_id else None
        if (rule or {}).get("flow") == "repayment" or entry["id"] in suggested:
            out.append(entry)
    return out
