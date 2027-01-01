#!/usr/bin/env python3
"""Cash flow: what came in, what went out, and what was left.

Mirrors ``web/js/cash_flow.js``. Spending answers "where does my money go"; cash
flow answers "did I keep any of it". The differences are deliberate:

  - Transfers never appear. A payment to a card and the move to savings are the
    owner's own money changing place, so counting either would invent income or
    spending that did not happen.
  - A merchant refund is money in: it is the shop handing money back.
  - A card payment with no statement behind it is money out, because it left the
    account and nothing else explains it.
  - Money moved into a brokerage is its own piece of money out, shown beside the
    spending rather than inside it, and it counts as money kept: it is still the
    owner's, just somewhere else.

This side has no category switches, so the defaults the web app starts with
apply: One-offs and Investing are out of the spending.
"""

from __future__ import annotations

from flow import INCOME, INVESTING, REFUND, REPAYMENT, SPENDING, TRANSFER
from plot_categories import INVESTING_CATEGORY

IN = "in"
OUT = "out"
INVESTED = "invested"

SIDE_LABELS = {IN: "Money in", OUT: "Money out"}


def cash_side(flow) -> str:
    """The side of the cash flow a row belongs on, or "" when it is neither.

    A repayment is money in by its sign, but it belongs on the **out** side: it
    is someone paying back a bill the visitor already paid, so counting it as
    income would inflate both sides and make the savings rate say the visitor
    kept money they only got back. It comes off the out side instead, which is
    where the bill it repays already is.
    """
    if not flow:
        return ""
    kind = flow["kind"]
    if kind == TRANSFER:
        return ""
    if kind == REPAYMENT:
        return OUT
    if kind in (INCOME, REFUND):
        return IN
    if kind == SPENDING:
        return OUT
    if kind == INVESTING:
        return INVESTED
    return ""


def signed_amount(row, flow) -> float:
    """The signed contribution of a row to the month's net: in is positive."""
    side = cash_side(flow)
    if not side:
        return 0.0
    amount = abs(float(row.get("amount") or 0))
    if flow and flow.get("kind") == REPAYMENT:
        return amount
    return amount if side == IN else -amount


def _month_of(iso) -> str:
    raw = str(iso or "")[:7]
    return raw if len(raw) == 7 and raw[4] == "-" else ""


def _contiguous(first: str, last: str) -> list[str]:
    if not first or not last or last < first:
        return []
    year, month = (int(part) for part in first.split("-"))
    end_year, end_month = (int(part) for part in last.split("-"))
    months: list[str] = []
    while year < end_year or (year == end_year and month <= end_month):
        months.append(f"{year:04d}-{month:02d}")
        month += 1
        if month > 12:
            month = 1
            year += 1
    return months


def _in_range(row, date_range) -> bool:
    if date_range is None:
        return True
    return date_range.contains_iso(row["transaction_date"])


def build_cash_flow_model(
    rows=None,
    *,
    flows=None,
    date_range=None,
    accounts=None,
    category_for=None,
    is_off=None,
    investing_in_spending: bool = False,
    month=None,
) -> dict:
    """Build the cash flow picture the web app draws.

    ``category_for`` names the category a row is shown under, so a row filed as
    Investing by hand is money invested rather than money spent. ``is_off``
    answers whether a category is switched off; with none passed, the web app's
    defaults apply (One-offs and Investing out).
    """
    keep = set(accounts) if accounts else None
    by_month: dict[str, dict] = {}
    counted = []

    for row in rows or []:
        account = str(row.get("card") or "").strip()
        if not account:
            continue
        if keep is not None and account not in keep:
            continue
        flow = flows.flow_for(row) if flows is not None else None
        side = cash_side(flow)
        category = str(category_for(row) or "").strip() if category_for else str(row.get("category") or "").strip()
        # A row the visitor filed as a spending category is spending, whatever
        # the detection read. A row they filed as Investing is money invested.
        # Only a row with no answer of its own takes the flow's reading.
        # "Uncategorized" is not an answer.
        filed = bool(category) and category not in (INVESTING_CATEGORY, "Uncategorized")
        if side == INVESTED and filed:
            side = OUT
        if category == INVESTING_CATEGORY and side != IN:
            side = INVESTED
        if not side:
            continue
        ym = _month_of(row.get("transaction_date"))
        if not ym:
            continue
        if not _in_range(row, date_range):
            continue
        if side == INVESTED and investing_in_spending:
            side = OUT
        if side != INVESTED and is_off is not None and is_off(category):
            continue

        amount = abs(float(row.get("amount") or 0))
        if not amount:
            continue

        entry = by_month.setdefault(
            ym,
            {
                "month": ym,
                "in": 0.0,
                "out": 0.0,
                "invested": 0.0,
                "in_count": 0,
                "out_count": 0,
                "invested_count": 0,
                "refund_in": 0.0,
                "repaid_out": 0.0,
                "rows": [],
            },
        )
        if side == IN:
            entry["in"] += amount
            entry["in_count"] += 1
            if flow["kind"] == REFUND:
                entry["refund_in"] += amount
        elif side == INVESTED:
            entry["invested"] += amount
            entry["invested_count"] += 1
        elif flow["kind"] == REPAYMENT:
            # Money back off a bill, not money spent. Subtracting it from the out
            # side is what keeps both sides honest: the bill is already there at
            # its full amount, and the repayment is the part that turned out not
            # to be the visitor's to pay.
            entry["out"] -= amount
            entry["repaid_out"] += amount
            entry["out_count"] += 1
        else:
            entry["out"] += amount
            entry["out_count"] += 1
        entry["rows"].append({"row": row, "flow": flow, "side": side, "amount": amount, "category": category})
        counted.append((row, side, amount))

    seen = sorted(by_month)
    months = _contiguous(seen[0], seen[-1]) if seen else []
    bars = []
    for ym in months:
        entry = by_month.get(ym)
        income = entry["in"] if entry else 0.0
        spending = entry["out"] if entry else 0.0
        invested = entry["invested"] if entry else 0.0
        bars.append(
            {
                "month": ym,
                "in": income,
                "out": spending,
                "invested": invested,
                # Money invested is still the owner's, so it stays on the kept
                # side: it is not subtracted here.
                "net": income - spending,
                "in_count": entry["in_count"] if entry else 0,
                "out_count": entry["out_count"] if entry else 0,
                "invested_count": entry["invested_count"] if entry else 0,
                "refund_in": entry["refund_in"] if entry else 0.0,
                "repaid_out": entry["repaid_out"] if entry else 0.0,
                "has_data": entry is not None,
            }
        )

    total_in = sum(bar["in"] for bar in bars)
    total_out = sum(bar["out"] for bar in bars)
    total_invested = sum(bar["invested"] for bar in bars)
    net = total_in - total_out
    savings_rate = net / total_in if total_in > 0 else None

    return {
        "months": months,
        "bars": bars,
        "selected": month if month in by_month else None,
        "total_in": total_in,
        "total_out": total_out,
        "total_invested": total_invested,
        "net": net,
        "savings_rate": savings_rate,
        "month_count": len(bars),
        "accounts": sorted({str(row.get("card")) for row, _side, _amount in counted}),
    }


def month_detail(model: dict, month: str) -> dict | None:
    """The income sources, outflow categories and brokerages behind one month."""
    if month not in model["months"]:
        return None
    bar = next(entry for entry in model["bars"] if entry["month"] == month)
    return {
        "month": month,
        "in": bar["in"],
        "out": bar["out"],
        "invested": bar["invested"],
        "net": bar["net"],
        "refund_in": bar["refund_in"],
        "repaid_out": bar.get("repaid_out", 0.0),
    }
