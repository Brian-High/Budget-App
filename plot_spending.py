#!/usr/bin/env python3
"""Plot monthly credit-card spending by card, with average and moving-average.

Reads the combined transactions CSV from combine_statements.py.

Each month shows one bar per credit card, plus:
  - a dotted horizontal line for overall average monthly total
  - a trailing moving-average line of total monthly spend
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

from date_ranges import DateRange, add_date_range_arguments, range_from_args
from flow import INCOME, TRANSFER

DEFAULT_INPUT = Path(__file__).resolve().parent / "data" / "combined_transactions.csv"
DEFAULT_OUTPUT = Path(__file__).resolve().parent / "data" / "monthly_spending.png"

# Stable display order / colors (unknown cards get extras from the palette)
CARD_ORDER = ["Amex", "Discover", "Journey", "Quicksilver", "Venmo", "Venmo paybacks"]
CARD_COLORS = {
    "Amex": "#1f77b4",
    "Discover": "#ff7f0e",
    "Journey": "#2ca02c",
    "Quicksilver": "#9467bd",
    "Venmo": "#008CFF",
    "Venmo paybacks": "#10b981",  # green for money received / net reduction
}
EXTRA_COLORS = ["#d62728", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22", "#17becf"]
AVG_COLOR = "#94a3b8"
MA_COLOR = "#f59e0b"

# Display name for money received on Venmo (shown as negative spend)
VENMO_PAYBACKS_CARD = "Venmo paybacks"
# Source card name(s) in combined CSV that can split into spend vs paybacks
VENMO_SOURCE_CARDS = frozenset({"venmo"})


def load_monthly_by_card(
    path: Path | None = None,
    cards: set[str] | None = None,
    date_range: DateRange | None = None,
    *,
    venmo_paybacks: bool = False,
    rows: list[dict] | None = None,
    drop_venmo_paybacks: bool = True,
    flows=None,
) -> tuple[list[str], list[str], dict[str, dict[str, float]]]:
    """Return (months, card_names, data[month][card] = amount).

    By default only positive amounts (spend) are included.

    When ``venmo_paybacks`` is True, rows on a Venmo-named card are split:
    - amount > 0 → card \"Venmo\" (money you sent, after invert-on-import)
    - amount < 0 → \"Venmo paybacks\" (money received; stays negative so it
      reduces monthly totals / averages)

    Requires the combined CSV to still contain those negative rows
    (Venmo mapping: invert amount on, spend only off).
    """
    if rows is None:
        if path is None or not Path(path).is_file():
            raise FileNotFoundError(
                f"No combined CSV at {path}. Run: python3 combine_statements.py"
            )
        with Path(path).open(newline="", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))

    data: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    seen_cards: set[str] = set()

    # If user filtered cards, still allow paybacks series when Venmo is included
    want_venmo = cards is None or any(c.lower() in VENMO_SOURCE_CARDS for c in cards)
    if cards and VENMO_PAYBACKS_CARD in cards:
        want_venmo = True

    for row in rows:
        card = (row.get("card") or "").strip()
        if not card:
            continue
        # A transfer between the owner's own accounts is not spending on either
        # side, so a card payment and the bank's debit for it both stay out.
        # Income stays out too; a refund does not, because it nets against the
        # month it landed in through the card's own sign.
        if flows is not None:
            flow = flows.flow_for(row)
            if flow is not None and flow["kind"] in (TRANSFER, INCOME):
                continue
        amount = float(row["amount"])
        tx_date = row["transaction_date"]
        if date_range is not None and not date_range.contains_iso(tx_date):
            continue
        # Personal filter used by the local CLI. The website passes False.
        if drop_venmo_paybacks:
            try:
                from import_mapping import should_drop_venmo_payback

                if should_drop_venmo_payback(
                    amount, card=card, source_file=row.get("source_file") or ""
                ):
                    continue
            except ImportError:
                pass
        month = tx_date[:7]
        is_venmo = card.lower() in VENMO_SOURCE_CARDS

        if venmo_paybacks and is_venmo and want_venmo:
            if amount > 0:
                # Optional filter: if cards set without Venmo, skip spend side
                if cards is not None and not any(
                    c.lower() in VENMO_SOURCE_CARDS for c in cards
                ):
                    pass
                else:
                    data[month]["Venmo"] += amount
                    seen_cards.add("Venmo")
            elif amount < 0:
                data[month][VENMO_PAYBACKS_CARD] += amount
                seen_cards.add(VENMO_PAYBACKS_CARD)
            continue

        # Default: spend only (ignore credits / paybacks)
        if cards and card not in cards:
            # allow case-insensitive Venmo match
            if not (is_venmo and any(c.lower() in VENMO_SOURCE_CARDS for c in cards)):
                continue
        # Credits are kept: a refund reduces the month it landed in.
        if amount == 0:
            continue
        data[month][card] += amount
        seen_cards.add(card)

    if not data:
        raise ValueError("No transactions matched the filters.")

    months = sorted(data.keys())
    # Prefer known order, then any extras alphabetically
    card_names = [c for c in CARD_ORDER if c in seen_cards]
    card_names += sorted(seen_cards - set(card_names))
    return months, card_names, {m: dict(data[m]) for m in months}


def monthly_totals(
    months: list[str],
    card_names: list[str],
    data: dict[str, dict[str, float]],
) -> list[float]:
    return [sum(data[m].get(c, 0.0) for c in card_names) for m in months]


def moving_average(values: list[float], window: int) -> list[float | None]:
    """Trailing moving average; None until the window is full."""
    if window < 1:
        raise ValueError("window must be >= 1")
    out: list[float | None] = []
    for i in range(len(values)):
        if i + 1 < window:
            out.append(None)
        else:
            chunk = values[i + 1 - window : i + 1]
            out.append(sum(chunk) / window)
    return out


def month_label(ym: str) -> str:
    """'2024-01' -> 'Jan 24'."""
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


def drop_edge_partial_months(
    months: list[str],
    data: dict[str, dict[str, float]],
    input_path: Path | None = None,
    cards: set[str] | None = None,
    min_days: int = 20,
    *,
    rows: list[dict] | None = None,
) -> tuple[list[str], dict[str, dict[str, float]]]:
    """Drop first/last months that look incomplete (few distinct transaction days)."""
    if not months:
        return months, data

    if rows is None:
        if input_path is None or not Path(input_path).is_file():
            raise FileNotFoundError(f"No combined CSV at {input_path}.")
        with Path(input_path).open(newline="", encoding="utf-8") as f:
            rows = list(csv.DictReader(f))

    days_in_month: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        card = (row.get("card") or "").strip()
        if cards and card not in cards:
            continue
        if float(row["amount"]) <= 0:
            continue
        d = row["transaction_date"]
        days_in_month[d[:7]].add(d)

    drop: set[str] = set()
    for edge in (months[0], months[-1]):
        if len(days_in_month.get(edge, set())) < min_days:
            drop.add(edge)

    months = [m for m in months if m not in drop]
    data = {m: data[m] for m in months}
    return months, data


def card_color(card: str, index: int) -> str:
    if card in CARD_COLORS:
        return CARD_COLORS[card]
    return EXTRA_COLORS[index % len(EXTRA_COLORS)]


def plot_monthly(
    months: list[str],
    card_names: list[str],
    data: dict[str, dict[str, float]],
    *,
    window: int = 3,
    title: str | None = None,
    output: Path | None = None,
    show: bool = True,
    close: bool | None = None,
) -> Figure:
    """Build the monthly-by-card figure.

    Returns the matplotlib Figure. When ``show`` is False and ``close`` is
    not set, the figure is left open for the caller (e.g. Streamlit).
    When ``close`` is True, the figure is closed after optional save/show.
    """
    totals = monthly_totals(months, card_names, data)
    avg = sum(totals) / len(totals)
    ma = moving_average(totals, window)

    n_series = len(card_names)
    x = np.arange(len(months))
    # Group width leaves a little gap between months
    group_width = 0.84
    width = group_width / max(n_series, 1)
    offsets = (np.arange(n_series) - (n_series - 1) / 2) * width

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

    # Wider when more series / months
    fig_w = max(12, len(months) * max(0.7, 0.18 * max(n_series, 1)))
    fig, ax = plt.subplots(figsize=(fig_w, 7))

    # One bar series per card
    for i, card in enumerate(card_names):
        values = [data[m].get(card, 0.0) for m in months]
        ax.bar(
            x + offsets[i],
            values,
            width,
            label=card,
            color=card_color(card, i),
            edgecolor="white",
            linewidth=0.4,
            zorder=3,
        )

    # Overall average as a dotted horizontal reference line
    ax.axhline(
        avg,
        color=AVG_COLOR,
        linestyle=":",
        linewidth=2.0,
        label=f"Avg month total (${avg:,.0f})",
        zorder=4,
    )

    # Moving average of total monthly spend
    ma_x = [i for i, v in enumerate(ma) if v is not None]
    ma_y = [v for v in ma if v is not None]
    if ma_x:
        ax.plot(
            ma_x,
            ma_y,
            color=MA_COLOR,
            linewidth=2.5,
            marker="o",
            markersize=4.5,
            label=f"{window}-mo moving avg (total)",
            zorder=5,
        )

    ax.set_xticks(x)
    ax.set_xticklabels([month_label(m) for m in months], rotation=45, ha="right")
    ax.set_ylabel("Spending ($)")
    ax.set_xlabel("Month")
    ax.yaxis.set_major_formatter(mticker.FuncFormatter(lambda v, _: f"${v:,.0f}"))

    if title is None:
        first, last = months[0], months[-1]
        title = f"Monthly spending by card ({month_label(first)} – {month_label(last)})"
    ax.set_title(title, fontsize=14, fontweight="semibold", pad=12)

    ax.legend(
        loc="upper left",
        frameon=True,
        fancybox=True,
        framealpha=0.95,
        ncol=2 if n_series >= 4 else 1,
    )
    ax.set_axisbelow(True)
    ax.set_xlim(-0.45, len(months) - 0.55)
    ax.margins(x=0.01)

    y_max = max(
        max(totals) if totals else 0,
        avg,
        max((v for v in ma_y), default=0),
        max((data[m].get(c, 0.0) for m in months for c in card_names), default=0),
    )
    ax.set_ylim(0, y_max * 1.18)

    total_spend = sum(totals)
    fig.text(
        0.99,
        0.01,
        f"Total: ${total_spend:,.0f}  ·  Avg month total: ${avg:,.0f}  ·  "
        f"Months: {len(months)}  ·  Generated {date.today().isoformat()}",
        ha="right",
        va="bottom",
        fontsize=8,
        color="#64748b",
    )

    fig.tight_layout(pad=0.6)
    fig.subplots_adjust(left=0.07, right=0.985, bottom=0.14)

    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(output, dpi=160, bbox_inches="tight")

    if show:
        plt.show()
    # Default close=True so CLI does not leak figures; Streamlit passes close=False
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
    ordered = [c for c in CARD_ORDER if c in cards]
    ordered += sorted(cards - set(ordered))
    return ordered


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Plot monthly spending with one bar per credit card, "
            "a dotted average line, and a moving-average line."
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
        "-w",
        "--window",
        type=int,
        default=3,
        help="Moving-average window in months (of total spend)",
    )
    parser.add_argument(
        "--card",
        action="append",
        dest="cards",
        metavar="NAME",
        help="Only include this card (repeatable). Example: --card Amex --card Journey",
    )
    parser.add_argument(
        "--list-cards",
        action="store_true",
        help="Print available card names and exit",
    )
    parser.add_argument(
        "--keep-partial",
        action="store_true",
        help="Keep incomplete first/last months (default: drop sparse edge months)",
    )
    parser.add_argument(
        "--no-save",
        action="store_true",
        help="Do not write a PNG file",
    )
    parser.add_argument(
        "--no-show",
        action="store_true",
        help="Do not open an interactive window (useful in scripts/CI)",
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

        date_range = range_from_args(args)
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

        months, card_names, data = load_monthly_by_card(
            args.input, cards=card_set, date_range=date_range
        )
        # Skip edge trimming when the user picked an explicit window
        ranged = date_range.start is not None or date_range.end is not None
        if not args.keep_partial and not ranged:
            before = len(months)
            months, data = drop_edge_partial_months(
                months, data, input_path=args.input, cards=card_set
            )
            dropped = before - len(months)
            if dropped:
                print(
                    f"Dropped {dropped} partial edge month(s). "
                    "Use --keep-partial to keep them."
                )

        if not months:
            print("error: no months left to plot after filtering.", file=sys.stderr)
            return 1

        # Shrink MA window if the range is shorter than requested
        window = args.window
        if window > len(months):
            window = max(1, len(months))
            if args.window != window:
                print(
                    f"Note: MA window reduced from {args.window} to {window} "
                    f"(only {len(months)} month(s) in range)."
                )

        title = args.title
        if title is None:
            if card_set and ranged:
                title = (
                    f"Monthly spending — {', '.join(sorted(card_set))} "
                    f"({date_range.label})"
                )
            elif card_set:
                title = f"Monthly spending — {', '.join(sorted(card_set))}"
            elif ranged:
                title = f"Monthly spending ({date_range.label})"
            # else: let plot_monthly invent from month span

        out = None if args.no_save else args.output
        plot_monthly(
            months,
            card_names,
            data,
            window=window,
            title=title,
            output=out,
            show=not args.no_show,
            close=True,
        )

        totals = monthly_totals(months, card_names, data)
        avg = sum(totals) / len(totals)
        print(f"Date range:     {date_range.label}")
        if date_range.start or date_range.end:
            print(
                f"  bounds:       "
                f"{date_range.start or '…'} → {date_range.end or '…'}"
            )
        print(f"Months plotted: {len(months)}")
        print(f"Cards:          {', '.join(card_names)}")
        print(f"Total spend:    ${sum(totals):,.2f}")
        print(f"Monthly avg:    ${avg:,.2f}")
        print(f"MA window:      {window} month(s)")
        if out:
            print(f"Saved:          {out}")
        return 0

    except (FileNotFoundError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
