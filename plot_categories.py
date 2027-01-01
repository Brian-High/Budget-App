#!/usr/bin/env python3
"""Visualize credit-card spending by category.

Produces a two-panel figure:
  1) Ranked horizontal bars of total spend by category
  2) Stacked monthly bars for top categories over time

Reads the combined transactions CSV from combine_statements.py.
By default, bank-specific category labels are normalized into shared groups.
"""

from __future__ import annotations

import argparse
import csv
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
import numpy as np
from matplotlib.figure import Figure

from chart_layout import horizontal_bar_range, matplotlib_category_label, money_label
from date_ranges import DateRange, add_date_range_arguments, range_from_args
from decisions import decision_for, rename_category
from merchant_rules import match_merchant_rule, refine_category
from flow import INCOME, INVESTING, REFUND, REPAYMENT, TRANSFER

DEFAULT_INPUT = Path(__file__).resolve().parent / "data" / "combined_transactions.csv"
DEFAULT_OUTPUT = Path(__file__).resolve().parent / "data" / "spending_by_category.png"

# Always shown as their own series (even at $0; never folded into Other).
CORE_CATEGORIES = ("Gas", "Groceries", "Restaurant")

# Money moved into a brokerage. It is not spending, so its rows are filed here
# and left out of the totals unless the caller asks for every row. The name is
# the one the web app's Investing switch uses.
INVESTING_CATEGORY = "Investing"

# The categories the web app's switches leave off until the visitor turns them
# on. This side has no switches, so it applies the same defaults and marks the
# rows, which is what keeps its totals equal to the web app's on a first visit.
_DEFAULT_OFF_CATEGORIES = frozenset({"One-offs", INVESTING_CATEGORY})

# Exact raw label → display group (case-sensitive as stored)
CATEGORY_EXACT: dict[str, str] = {
    # Capital One
    "Dining": "Restaurant",
    "Merchandise": "Merchandise",
    "Gas/Automotive": "Gas",
    "Entertainment": "Entertainment",
    "Health Care": "Health",
    "Other Travel": "Travel",
    "Airfare": "Travel",
    "Other Services": "Services",
    "Other": "Other",
    "Phone/Cable": "Services",
    "Internet": "Services",
    "Insurance": "Insurance",
    "Fee/Interest Charge": "Fees & interest",
    # Discover
    "Restaurants": "Restaurant",
    "Gasoline": "Gas",
    "Travel/ Entertainment": "Entertainment",
    "Services": "Services",
    "Supermarkets": "Groceries",
    "Home Improvement": "Merchandise",
    "Fees": "Fees & interest",
    "Interest": "Fees & interest",
    "Payments and Credits": "Other",
    "Awards and Rebate Credits": "Other",
    # Bank statements file their own way. These are the labels the common banks
    # write, mapped onto the display categories the app already has.
    "Rent/Mortgage": "Rent",
    "Rent or Mortgage": "Rent",
    "Mortgage": "Rent",
    "Housing": "Rent",
    "Utilities": "Utilities",
    "Bills/Utilities": "Utilities",
    "Electric Utilities": "Utilities",
    "Water/Sewer": "Utilities",
    "Telephone/Cable": "Utilities",
    "Telecom": "Utilities",
    "Venmo/Zelle": "Venmo & Zelle",
    "P2P": "Venmo & Zelle",
    "Check": "Checks",
    "Checks Paid": "Checks",
    "Paper Check": "Checks",
    # A broker's own label for a contribution.
    "Investments": "Investing",
    "Investment": "Investing",
    "Brokerage": "Investing",
    "Retirement": "Investing",
}

# Substring / prefix rules for rich Amex-style labels (checked after exact)
# Order matters: first match wins.
CATEGORY_RULES: list[tuple[str, str]] = [
    ("groceries", "Groceries"),
    ("pharmacies", "Health"),
    ("restaurant", "Restaurant"),
    ("bar & café", "Restaurant"),
    ("bar & cafe", "Restaurant"),
    ("dining", "Restaurant"),
    ("fuel", "Gas"),
    ("auto services", "Gas"),
    ("transportation", "Gas"),
    ("gasoline", "Gas"),
    ("entertainment", "Entertainment"),
    ("theatrical", "Entertainment"),
    ("attractions", "Entertainment"),
    ("airfare", "Travel"),
    ("airline", "Travel"),
    ("lodging", "Travel"),
    ("travel", "Travel"),
    ("merchandise", "Merchandise"),
    ("clothing", "Merchandise"),
    ("hardware", "Merchandise"),
    ("sporting", "Merchandise"),
    ("wholesale", "Merchandise"),
    ("mail order", "Merchandise"),
    ("internet purchase", "Merchandise"),
    ("internet services", "Services"),
    ("business services", "Services"),
    ("banking", "Services"),
    ("insurance", "Insurance"),
    ("fees", "Fees & interest"),
    ("education", "Other"),
    ("miscellaneous", "Other"),
    # A bank's own wording for the things a checking account pays for.
    ("rent", "Rent"),
    ("mortgage", "Rent"),
    ("utilit", "Utilities"),
    ("electric", "Utilities"),
    ("water/sewer", "Utilities"),
    ("venmo", "Venmo & Zelle"),
    ("zelle", "Venmo & Zelle"),
    ("cash app", "Venmo & Zelle"),
    ("paypal", "Venmo & Zelle"),
    ("check", "Checks"),
    ("cheque", "Checks"),
    # Bank wording for a contribution, for the rows the flow reads as investing.
    ("brokerage", "Investing"),
    ("roth ira", "Investing"),
    ("401k", "Investing"),
    ("401(k)", "Investing"),
    ("ira contribution", "Investing"),
]

# Preferred legend / stack order (remaining groups sort by total spend)
GROUP_ORDER = [
    # Housing and utilities first: they are the bills a checking account pays,
    # and the two largest fixed costs in most months.
    "Rent",
    "Utilities",
    "Groceries",
    "Restaurant",
    "Gas",
    "Merchandise",
    "Amazon",
    "Home improvement",
    "Outdoor",
    "Entertainment",
    "Travel",
    "Auto",
    "Subscriptions",
    "Services",
    "Health",
    "Insurance",
    "Education",
    "Venmo & Zelle",
    "Checks",
    "Fees & interest",
    # Last of the named groups, and off by default: it is not a cost of living.
    "Investing",
    "Other",
    "Uncategorized",
]

# Distinct colors for common groups
GROUP_COLORS: dict[str, str] = {
    "Groceries": "#2ca02c",
    "Restaurant": "#ff7f0e",
    "Gas": "#d62728",
    "Merchandise": "#1f77b4",
    "Amazon": "#ff9900",
    "Home improvement": "#8c564b",
    "Outdoor": "#98df8a",
    "Entertainment": "#9467bd",
    "Travel": "#17becf",
    "Auto": "#7f7f7f",
    "Subscriptions": "#e377c2",
    "Services": "#bcbd22",
    "Health": "#aec7e8",
    "Insurance": "#c49c94",
    "Education": "#dbdb8d",
    "Fees & interest": "#c7c7c7",
    "Other": "#9edae5",
    "Uncategorized": "#d62728",
    "Investing": "#4aa540",
}
EXTRA_COLORS = [
    "#393b79",
    "#637939",
    "#8c6d31",
    "#843c39",
    "#7b4173",
    "#5254a3",
    "#6b6ecf",
]


def normalize_category(raw: str) -> str:
    """Map a bank category label to a shared display group."""
    label = (raw or "").strip()
    if not label:
        return "Uncategorized"
    if label in CATEGORY_EXACT:
        return CATEGORY_EXACT[label]
    lower = label.lower()
    for needle, group in CATEGORY_RULES:
        if needle in lower:
            return group
    return label  # unknown raw labels kept as-is


def display_category_for(row: dict) -> str:
    """The category a row is shown under, before any per-charge decision.

    One definition, so a raw bank label resolves the same way wherever it is
    read. Mirrors ``displayCategoryFor`` in ``web/js/plot_categories.js``: a
    row filed as One-offs or Investing is that, whatever its description says.
    """
    raw = str(row.get("category") or "").strip()
    if raw == "One-offs":
        return "One-offs"
    if raw == INVESTING_CATEGORY:
        return INVESTING_CATEGORY
    return refine_category(
        str(row.get("description") or ""),
        raw,
        normalize_bank=normalize_category,
        use_rules=True,
    )


def load_transactions(
    path: Path | None = None,
    cards: set[str] | None = None,
    *,
    normalize: bool = True,
    use_merchant_rules: bool = True,
    date_range: DateRange | None = None,
    rows: list[dict] | None = None,
    drop_venmo_paybacks: bool = True,
    flows=None,
    include_non_spending: bool = False,
    decisions=None,
) -> list[dict[str, str | float]]:
    if rows is None:
        if path is None or not Path(path).is_file():
            raise FileNotFoundError(
                f"No combined CSV at {path}. Run: python3 combine_statements.py"
            )
        with Path(path).open(newline="", encoding="utf-8") as f:
            source_rows = list(csv.DictReader(f))
    else:
        source_rows = rows

    def bank_to_group(raw: str) -> str:
        if normalize:
            return normalize_category(raw)
        return raw.strip() or "Uncategorized"

    loaded: list[dict[str, str | float]] = []
    rule_hits = 0
    for row in source_rows:
        card = (row.get("card") or "").strip()
        if cards and card not in cards:
            continue
        amount = float(row["amount"])
        # Credits are kept and subtracted, so a refund reduces the month it
        # landed in. A zero row carries no information either way.
        if amount == 0:
            continue
        tx_date = row["transaction_date"]
        if date_range is not None and not date_range.contains_iso(tx_date):
            continue
        if drop_venmo_paybacks:
            try:
                from import_mapping import should_drop_venmo_payback

                if should_drop_venmo_payback(
                    amount,
                    card=card,
                    source_file=row.get("source_file") or "",
                ):
                    continue
            except ImportError:
                pass
        raw_cat = (row.get("category") or "").strip()
        description = row.get("description") or ""
        if use_merchant_rules and normalize:
            category = refine_category(
                description,
                raw_cat,
                normalize_bank=normalize_category,
                use_rules=True,
            )
            if match_merchant_rule(description):
                rule_hits += 1
        elif use_merchant_rules and not normalize:
            # Rules still apply; fall back to raw bank label
            hit = match_merchant_rule(description)
            category = hit if hit else bank_to_group(raw_cat)
            if hit:
                rule_hits += 1
        else:
            category = bank_to_group(raw_cat)

        # A decision outranks everything above it: the visitor was looking at
        # the charge, not at the pattern that guessed wrong. The order is the
        # one the sheet offers — this charge, then the repeating payment it
        # belongs to, then its merchant — so a one-off edit is never overwritten
        # by a rule saved for the series around it.
        decision = decision_for(decisions, row) if decisions is not None else None
        if decision and decision["hidden"]:
            continue
        decided = rename_category(decisions, decision["category"]) if decision and decision["category"] else ""
        shown = decided or rename_category(decisions, category)

        flow = flows.flow_for(row) if flows is not None else None
        # A repayment is money coming back for something this visitor paid for.
        # It is not spending of its own, so it does not get a category of its
        # own: it lands in the category it repays, as a negative, and reduces
        # that month the way a refund does. Without a target there is nothing to
        # reduce, so it stays out rather than inventing a category for it.
        repays = str((flow or {}).get("repayment_for") or "").strip() if (flow or {}).get("kind") == REPAYMENT else ""
        if repays:
            shown = rename_category(decisions, repays)
        elif flow is not None:
            # The flow decides whether this row is spending at all. A transfer
            # between the owner's own accounts, income and a merchant refund are
            # not new spending, so they are left out of the category totals
            # unless the caller wants every row.
            if flow["kind"] == INVESTING:
                # Money moved into a brokerage is not a cost of living, so it is
                # filed under Investing and marked off. The row stays, exactly
                # as the web app keeps it for the Investing switch: this side
                # has no switches, so the default — out of the totals — is the
                # whole behaviour.
                if not decided:
                    shown = INVESTING_CATEGORY
            elif not include_non_spending:
                if flow["kind"] in (INCOME, REFUND, TRANSFER, REPAYMENT):
                    continue
                if flow.get("unmatched_payment"):
                    from flow import UNMATCHED_PAYMENT_CATEGORY

                    shown = decided or UNMATCHED_PAYMENT_CATEGORY

        loaded.append(
            {
                "card": card,
                "month": tx_date[:7],
                "date": tx_date,
                "amount": -abs(amount) if repays else amount,
                "category": shown,
                "raw_category": raw_cat,
                "description": description,
                "flow": flow["kind"] if flow else "",
                "flow_hint": (flow or {}).get("hint", ""),
                # Money back against a category reads as a credit on that
                # category, so the lists can show it as a negative line rather
                # than as spending.
                "repayment_for": repays,
                "decided": bool(decision and decision["category"]),
                # A switched-off category keeps its charge: it is marked here and
                # left out of the arithmetic further down. This side has no
                # switches, so the defaults apply, which is the same answer a
                # first visit to the web app gives.
                "category_off": shown in _DEFAULT_OFF_CATEGORIES,
            }
        )

    if not loaded:
        raise ValueError("No transactions matched the filters.")
    # Stash for CLI summary via attribute (kept simple)
    load_transactions.last_rule_hits = rule_hits  # type: ignore[attr-defined]
    return loaded


def drop_edge_partial_months(
    rows: list[dict[str, str | float]],
    min_days: int = 20,
) -> list[dict[str, str | float]]:
    if not rows:
        return rows
    months = sorted({str(r["month"]) for r in rows})
    days_in_month: dict[str, set[str]] = defaultdict(set)
    for r in rows:
        days_in_month[str(r["month"])].add(str(r["date"]))

    drop: set[str] = set()
    for edge in (months[0], months[-1]):
        if len(days_in_month.get(edge, set())) < min_days:
            drop.add(edge)

    if not drop:
        return rows
    return [r for r in rows if str(r["month"]) not in drop]


def aggregate(
    rows: list[dict[str, str | float]],
    *,
    always: tuple[str, ...] = CORE_CATEGORIES,
) -> tuple[list[str], dict[str, float], list[str], dict[str, dict[str, float]]]:
    """Return (categories_by_total, totals, months, monthly[month][category]).

    Core categories in ``always`` are seeded at $0 so they always appear.
    """
    totals: dict[str, float] = defaultdict(float)
    monthly: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))

    for cat in always:
        totals[cat] = 0.0

    for r in rows:
        # A switched-off category is not part of any total, stack or average.
        if r.get("category_off"):
            continue
        cat = str(r["category"])
        month = str(r["month"])
        amount = float(r["amount"])
        totals[cat] += amount
        monthly[month][cat] += amount

    months = sorted(monthly.keys())
    # Ensure core categories exist in every month bucket (0 if no spend)
    for m in months:
        for cat in always:
            monthly[m].setdefault(cat, 0.0)

    categories = sorted(totals.keys(), key=lambda c: (-totals[c], c))
    # Keep core categories first among ties at zero by preferred order
    for cat in reversed(always):
        if cat in categories:
            categories.remove(cat)
            # Insert after other positive-spend cats, or at end if all zero
            insert_at = next(
                (i for i, c in enumerate(categories) if totals[c] <= totals[cat]),
                len(categories),
            )
            categories.insert(insert_at, cat)

    return categories, dict(totals), months, {m: dict(monthly[m]) for m in months}


def month_label(ym: str) -> str:
    y, m = ym.split("-")
    names = (
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
    )
    return f"{names[int(m) - 1]} {y[2:]}"


def color_for(group: str, index: int) -> str:
    if group in GROUP_COLORS:
        return GROUP_COLORS[group]
    return EXTRA_COLORS[index % len(EXTRA_COLORS)]


def order_stack_categories(categories: list[str], totals: dict[str, float]) -> list[str]:
    """Stable-ish order: preferred groups first (by spend), then the rest by spend."""
    preferred = [c for c in GROUP_ORDER if c in totals]
    rest = [c for c in categories if c not in preferred]
    preferred.sort(key=lambda c: -totals[c])
    rest.sort(key=lambda c: -totals[c])
    return preferred + rest


def pick_plot_categories(
    stack_order: list[str],
    totals: dict[str, float],
    top_n: int,
    always: tuple[str, ...] = CORE_CATEGORIES,
) -> tuple[list[str], list[str]]:
    """Choose named series vs remainder (Other).

    ``top_n`` is the max number of named categories (including core).
    Core categories are always kept even if that exceeds top_n slightly
    when top_n < len(core) — then only core are named.
    """
    always_set = set(always)
    core = [c for c in always if c in totals or c in stack_order]
    # Fill remaining slots from non-core by spend order
    non_core = [c for c in stack_order if c not in always_set]
    slots_left = max(0, int(top_n) - len(core))
    top_rest = non_core[:slots_left]
    remainder = non_core[slots_left:]

    # Named series: core first (preferred order), then other top by spend
    core_ordered = [c for c in GROUP_ORDER if c in core]
    core_ordered += [c for c in core if c not in core_ordered]
    top_rest_sorted = sorted(top_rest, key=lambda c: -totals.get(c, 0.0))
    plot_named = core_ordered + top_rest_sorted
    return plot_named, remainder


def categories_rolled_into_other(
    categories: list[str],
    totals: dict[str, float],
    top_n: int,
    always: tuple[str, ...] = CORE_CATEGORIES,
) -> tuple[list[str], list[str], list[dict[str, float | str]]]:
    """Return (named_categories, remainder_names, remainder_rows for tables).

    remainder_rows: [{category, total}, ...] sorted by spend desc.
    """
    stack_order = order_stack_categories(categories, totals)
    top, remainder = pick_plot_categories(stack_order, totals, top_n, always=always)
    detail = [
        {"category": c, "total": round(float(totals.get(c, 0.0)), 2)}
        for c in remainder
    ]
    detail.sort(key=lambda r: -float(r["total"]))
    return top, remainder, detail


def fold_remainder_into_other(
    top: list[str],
    remainder: list[str],
    totals: dict[str, float],
    monthly: dict[str, dict[str, float]],
    months: list[str],
) -> tuple[list[str], dict[str, float], dict[str, dict[str, float]], bool]:
    """Collapse remainder into a single ``Other`` series (no duplicate name).

    If a real category named ``Other`` is already in ``top``, remainder dollars
    are merged into it rather than adding a second ``Other`` series.

    Returns (plot_cats, bar_totals, monthly_plot, used_other_bucket).
    """
    if not remainder:
        plot_cats = list(top)
        bar_totals = {c: totals.get(c, 0.0) for c in plot_cats}
        monthly_plot = {
            m: {c: monthly[m].get(c, 0.0) for c in plot_cats} for m in months
        }
        return plot_cats, bar_totals, monthly_plot, False

    top_without_other = [c for c in top if c != "Other"]
    other_was_named = "Other" in top

    other_total = sum(totals.get(c, 0.0) for c in remainder)
    if other_was_named:
        other_total += totals.get("Other", 0.0)

    plot_cats = top_without_other + ["Other"]
    bar_totals = {c: totals.get(c, 0.0) for c in top_without_other}
    bar_totals["Other"] = other_total

    monthly_plot: dict[str, dict[str, float]] = {}
    for m in months:
        bucket = {c: monthly[m].get(c, 0.0) for c in top_without_other}
        other_m = sum(monthly[m].get(c, 0.0) for c in remainder)
        if other_was_named:
            other_m += monthly[m].get("Other", 0.0)
        bucket["Other"] = other_m
        monthly_plot[m] = bucket

    return plot_cats, bar_totals, monthly_plot, True


def plot_categories(
    categories: list[str],
    totals: dict[str, float],
    months: list[str],
    monthly: dict[str, dict[str, float]],
    *,
    top_n: int = 8,
    title: str | None = None,
    output: Path | None = None,
    show: bool = True,
    close: bool | None = None,
) -> Figure:
    """Build the dual-panel category figure. See plot_spending.plot_monthly."""
    stack_order = order_stack_categories(categories, totals)
    top, remainder = pick_plot_categories(stack_order, totals, top_n)

    plot_cats, bar_totals, monthly_plot, used_other = fold_remainder_into_other(
        top, remainder, totals, monthly, months
    )

    # Ranked list for horizontal bars (by amount desc)
    bar_cats = sorted(bar_totals.keys(), key=lambda c: bar_totals[c])

    plt.rcParams.update(
        {
            "font.family": "sans-serif",
            "font.size": 10,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.grid": True,
            "grid.alpha": 0.25,
            "grid.linestyle": "--",
            "figure.facecolor": "white",
            "axes.facecolor": "#fafafa",
        }
    )

    fig_w = max(12, len(months) * 0.45)
    fig, (ax_bar, ax_stack) = plt.subplots(
        2,
        1,
        figsize=(fig_w, 9.5),
        gridspec_kw={"height_ratios": [1.0, 1.35], "hspace": 0.38},
        layout="constrained",
    )

    colors = {c: color_for(c, i) for i, c in enumerate(plot_cats)}
    # Other gets neutral if collapsed
    if "Other" in colors and "Other" not in GROUP_COLORS:
        colors["Other"] = "#c7c7c7"

    # --- Panel 1: horizontal totals ---
    y = np.arange(len(bar_cats))
    amounts = [bar_totals[c] for c in bar_cats]
    ax_bar.barh(
        y,
        amounts,
        color=[colors.get(c, "#999999") for c in bar_cats],
        edgecolor="white",
        linewidth=0.5,
        zorder=3,
    )
    ax_bar.set_yticks(y)
    ax_bar.set_yticklabels([money_label(val) for val in amounts])
    ax_bar.set_xlabel("Total spending ($)")
    ax_bar.xaxis.set_major_formatter(mticker.FuncFormatter(lambda v, _: f"${v:,.0f}"))
    ax_bar.set_title("Total spend by category", fontsize=12, fontweight="semibold")
    ax_bar.set_axisbelow(True)
    ax_bar.tick_params(axis="y", length=0)

    x_max = horizontal_bar_range(max(amounts) if amounts else 0.0)[1]
    ax_bar.set_xlim(0, x_max)
    for i, (cat, val) in enumerate(zip(bar_cats, amounts)):
        matplotlib_category_label(ax_bar, cat, val, i, x_max)

    # --- Panel 2: monthly stacked ---
    x = np.arange(len(months))
    bottoms = np.zeros(len(months))
    # Stack in reverse of legend preference so largest preferred groups sit lower? 
    # Stack bottom-up in plot_cats order (stable legend).
    for cat in plot_cats:
        vals = np.array([monthly_plot[m].get(cat, 0.0) for m in months])
        ax_stack.bar(
            x,
            vals,
            bottom=bottoms,
            width=0.72,
            label=cat,
            color=colors.get(cat, "#999999"),
            edgecolor="white",
            linewidth=0.3,
            zorder=3,
        )
        bottoms = bottoms + vals

    ax_stack.set_xticks(x)
    ax_stack.set_xticklabels([month_label(m) for m in months], rotation=45, ha="right")
    ax_stack.set_ylabel("Spending ($)")
    ax_stack.set_xlabel("Month")
    ax_stack.yaxis.set_major_formatter(mticker.FuncFormatter(lambda v, _: f"${v:,.0f}"))
    ax_stack.set_title(
        f"Monthly spend by category (top {min(top_n, len(top))} + Other)"
        if used_other
        else "Monthly spend by category",
        fontsize=12,
        fontweight="semibold",
    )
    ax_stack.legend(
        loc="upper left",
        frameon=True,
        fancybox=True,
        framealpha=0.95,
        ncol=2 if len(plot_cats) > 5 else 1,
    )
    ax_stack.set_axisbelow(True)
    ax_stack.set_xlim(-0.45, len(months) - 0.55)
    ax_stack.margins(x=0.01)
    if len(bottoms):
        ax_stack.set_ylim(0, max(bottoms) * 1.12)

    grand = sum(totals.values())
    if title is None:
        first, last = months[0], months[-1]
        title = (
            f"Spending by category "
            f"({month_label(first)} – {month_label(last)})"
        )
    fig.suptitle(title, fontsize=14, fontweight="semibold")

    fig.text(
        0.99,
        0.005,
        f"Total: ${grand:,.0f}  ·  Categories: {len(categories)}  ·  "
        f"Months: {len(months)}  ·  Generated {date.today().isoformat()}",
        ha="right",
        va="bottom",
        fontsize=8,
        color="#64748b",
    )

    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(output, dpi=160, bbox_inches="tight")

    if show:
        plt.show()
    if close is None:
        close = True
    if close:
        plt.close(fig)

    return fig


def list_cards(path: Path) -> list[str]:
    cards: set[str] = set()
    with path.open(newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row.get("card"):
                cards.add(row["card"])
    return sorted(cards)


def build_rule_report(
    path: Path | None = None,
    cards: set[str] | None = None,
    date_range: DateRange | None = None,
    *,
    rows: list[dict] | None = None,
    drop_venmo_paybacks: bool = True,
    flows=None,
) -> dict:
    """Compare bank-only vs merchant-rules categorization.

    Returns dict with keys: bank_totals, refined_totals, transitions
    (list of {from, to, count, dollars}), rule_hits.
    """
    from collections import Counter

    bank_rows = load_transactions(
        path,
        cards=cards,
        normalize=True,
        use_merchant_rules=False,
        date_range=date_range,
        rows=rows,
        drop_venmo_paybacks=drop_venmo_paybacks,
        flows=flows,
    )
    refined_rows = load_transactions(
        path,
        cards=cards,
        normalize=True,
        use_merchant_rules=True,
        date_range=date_range,
        rows=rows,
        drop_venmo_paybacks=drop_venmo_paybacks,
        flows=flows,
    )

    bank_totals: dict[str, float] = defaultdict(float)
    refined_totals: dict[str, float] = defaultdict(float)
    transitions: Counter[tuple[str, str]] = Counter()
    transition_dollars: dict[tuple[str, str], float] = defaultdict(float)

    for b, r in zip(bank_rows, refined_rows, strict=True):
        bc, rc = str(b["category"]), str(r["category"])
        amt = float(b["amount"])
        bank_totals[bc] += amt
        refined_totals[rc] += amt
        if bc != rc:
            transitions[(bc, rc)] += 1
            transition_dollars[(bc, rc)] += amt

    ranked = sorted(transition_dollars.items(), key=lambda kv: -kv[1])
    return {
        "bank_totals": dict(bank_totals),
        "refined_totals": dict(refined_totals),
        "transitions": [
            {
                "from": src,
                "to": dst,
                "count": transitions[(src, dst)],
                "dollars": dollars,
            }
            for (src, dst), dollars in ranked
        ],
        "rule_hits": getattr(load_transactions, "last_rule_hits", 0),
    }


def _print_rule_report(
    path: Path,
    cards: set[str] | None,
    date_range: DateRange | None,
) -> int:
    """Show how merchant rules reclassify bank labels (by dollars)."""
    report = build_rule_report(path, cards, date_range)
    bank_totals = report["bank_totals"]
    refined_totals = report["refined_totals"]

    print("Category totals — bank-only vs merchant rules")
    print(f"{'category':22} {'bank':>12} {'refined':>12} {'delta':>12}")
    all_cats = sorted(
        set(bank_totals) | set(refined_totals),
        key=lambda c: -(refined_totals.get(c, 0) or bank_totals.get(c, 0)),
    )
    for cat in all_cats:
        b = bank_totals.get(cat, 0.0)
        r = refined_totals.get(cat, 0.0)
        if b == 0 and r == 0:
            continue
        print(f"{cat:22} ${b:10,.0f} ${r:10,.0f} ${r - b:10,.0f}")

    print("\nTop reclassifications (bank → refined):")
    for row in report["transitions"][:20]:
        print(
            f"  ${row['dollars']:10,.0f}  n={row['count']:4d}  "
            f"{row['from']} → {row['to']}"
        )

    print(f"\nTransactions matched by merchant rules: {report['rule_hits']}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Plot spending by category: ranked totals and monthly stacked mix. "
            "Uses merchant description rules by default."
        ),
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "-i",
        "--input",
        type=Path,
        default=DEFAULT_INPUT,
        help="Combined transactions CSV",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Where to save the chart PNG",
    )
    parser.add_argument(
        "--top",
        type=int,
        default=8,
        help="How many top categories to show in the monthly stack (rest → Other)",
    )
    parser.add_argument(
        "--card",
        action="append",
        dest="cards",
        metavar="NAME",
        help="Only include this card (repeatable)",
    )
    parser.add_argument(
        "--list-cards",
        action="store_true",
        help="Print available card names and exit",
    )
    parser.add_argument(
        "--raw",
        action="store_true",
        help="Use raw bank category labels (skip normalization and merchant rules)",
    )
    parser.add_argument(
        "--bank-only",
        action="store_true",
        help="Use normalized bank categories only (skip merchant description rules)",
    )
    parser.add_argument(
        "--report-rules",
        action="store_true",
        help="Print merchant-rules reclassification report and exit (no plot)",
    )
    parser.add_argument(
        "--keep-partial",
        action="store_true",
        help="Keep incomplete first/last months",
    )
    parser.add_argument(
        "--no-save",
        action="store_true",
        help="Do not write a PNG file",
    )
    parser.add_argument(
        "--no-show",
        action="store_true",
        help="Do not open an interactive window",
    )
    parser.add_argument(
        "--title",
        type=str,
        default=None,
        help="Custom chart title",
    )
    add_date_range_arguments(parser)
    args = parser.parse_args(argv)

    try:
        if args.list_cards:
            for c in list_cards(args.input):
                print(c)
            return 0

        if args.top < 1:
            print("error: --top must be >= 1", file=sys.stderr)
            return 1

        date_range = range_from_args(args)
        ranged = date_range.start is not None or date_range.end is not None
        card_set = set(args.cards) if args.cards else None
        if card_set:
            known = set(list_cards(args.input))
            unknown = card_set - known
            if unknown:
                print(
                    f"error: unknown card(s): {', '.join(sorted(unknown))}. "
                    f"Available: {', '.join(sorted(known))}",
                    file=sys.stderr,
                )
                return 1

        use_rules = not args.raw and not args.bank_only
        if args.report_rules:
            return _print_rule_report(args.input, card_set, date_range)

        rows = load_transactions(
            args.input,
            cards=card_set,
            normalize=not args.raw,
            use_merchant_rules=use_rules,
            date_range=date_range,
        )
        if not args.keep_partial and not ranged:
            before_months = len({r["month"] for r in rows})
            rows = drop_edge_partial_months(rows)
            after_months = len({r["month"] for r in rows})
            dropped = before_months - after_months
            if dropped:
                print(
                    f"Dropped {dropped} partial edge month(s). "
                    "Use --keep-partial to keep them."
                )

        always = CORE_CATEGORIES if not args.raw else ()
        categories, totals, months, monthly = aggregate(rows, always=always)
        title = args.title
        if title is None:
            if card_set and ranged:
                title = (
                    f"Spending by category — {', '.join(sorted(card_set))} "
                    f"({date_range.label})"
                )
            elif card_set:
                title = f"Spending by category — {', '.join(sorted(card_set))}"
            elif ranged:
                title = f"Spending by category ({date_range.label})"

        out = None if args.no_save else args.output
        plot_categories(
            categories,
            totals,
            months,
            monthly,
            top_n=args.top,
            title=title,
            output=out,
            show=not args.no_show,
            close=True,
        )

        print(f"Date range:     {date_range.label}")
        if date_range.start or date_range.end:
            print(
                f"  bounds:       "
                f"{date_range.start or '…'} → {date_range.end or '…'}"
            )
        mode = (
            "raw bank"
            if args.raw
            else "bank-only"
            if args.bank_only
            else "merchant rules + bank"
        )
        print(f"Months plotted: {len(months)}")
        print(f"Categories:     {len(categories)} ({mode})")
        if use_rules:
            hits = getattr(load_transactions, "last_rule_hits", 0)
            print(f"Rule matches:   {hits} transaction(s)")
        print(f"Total spend:    ${sum(totals.values()):,.2f}")
        print("Top categories:")
        for cat in categories[:10]:
            print(f"  ${totals[cat]:10,.2f}  {cat}")
        if out:
            print(f"Saved:          {out}")
        return 0

    except (FileNotFoundError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
