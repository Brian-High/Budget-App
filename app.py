#!/usr/bin/env python3
"""Interactive budget dashboard (Streamlit).

Run:
    streamlit run app.py
"""

from __future__ import annotations

import io
from datetime import date
from pathlib import Path

import matplotlib.pyplot as plt
import streamlit as st

from combine_statements import combine_statements, write_combined
from date_ranges import DateRange, resolve_date_range, resolve_preset
from plot_categories import (
    CORE_CATEGORIES,
    aggregate,
    build_rule_report,
    drop_edge_partial_months as drop_edge_cats,
    list_cards as list_cards_cat,
    load_transactions,
    plot_categories,
)
from plot_spending import (
    drop_edge_partial_months as drop_edge_cards,
    list_cards as list_cards_spend,
    load_monthly_by_card,
    monthly_totals,
    plot_monthly,
)

ROOT = Path(__file__).resolve().parent
DEFAULT_CSV = ROOT / "data" / "combined_transactions.csv"
DEFAULT_STATEMENTS = ROOT / "data" / "statements"
SPEND_PNG = ROOT / "data" / "monthly_spending.png"
CAT_PNG = ROOT / "data" / "spending_by_category.png"

PRESET_LABELS = {
    "all": "All time",
    "last_month": "Last month",
    "last_3_months": "Last 3 months",
    "ytd": "Year to date",
    "last_year": "Last year",
    "custom": "Custom",
}


def _fig_to_png_bytes(fig) -> bytes:
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=160, bbox_inches="tight")
    buf.seek(0)
    return buf.read()


def _show_fig(fig) -> bytes:
    """Render figure in Streamlit and return PNG bytes; always close fig."""
    png = _fig_to_png_bytes(fig)
    st.pyplot(fig, clear_figure=True, use_container_width=True)
    plt.close(fig)
    return png


@st.cache_data(show_spinner=False)
def _cached_cards(path_str: str, mtime: float) -> list[str]:
    path = Path(path_str)
    return list_cards_spend(path)


@st.cache_data(show_spinner=False)
def _cached_row_count(path_str: str, mtime: float) -> int:
    import csv

    with Path(path_str).open(newline="", encoding="utf-8") as f:
        return sum(1 for _ in csv.DictReader(f))


def resolve_ui_date_range(
    preset_key: str,
    custom_from: date | None,
    custom_to: date | None,
) -> DateRange:
    if preset_key == "custom":
        return resolve_date_range(
            start=custom_from.isoformat() if custom_from else None,
            end=custom_to.isoformat() if custom_to else None,
        )
    return resolve_preset(preset_key)


def sidebar_filters() -> dict:
    st.sidebar.header("Filters")

    st.sidebar.subheader("Data")
    csv_path = st.sidebar.text_input(
        "Combined CSV path",
        value=str(DEFAULT_CSV),
        help="Output of combine_statements.py",
    )
    path = Path(csv_path).expanduser()
    if not path.is_file():
        st.sidebar.error("CSV not found. Run combine or fix the path.")
        cards: list[str] = []
        row_count = 0
        mtime = 0.0
    else:
        mtime = path.stat().st_mtime
        try:
            cards = _cached_cards(str(path.resolve()), mtime)
            row_count = _cached_row_count(str(path.resolve()), mtime)
        except Exception as exc:  # noqa: BLE001
            st.sidebar.error(f"Could not read CSV: {exc}")
            cards, row_count = [], 0

    col_a, col_b = st.sidebar.columns(2)
    with col_a:
        if st.button("↻ Reload", use_container_width=True):
            st.cache_data.clear()
            st.rerun()
    with col_b:
        recombine = st.button("Recombine", use_container_width=True)

    if recombine:
        try:
            with st.spinner("Combining statements…"):
                rows, per_file, stats = combine_statements(DEFAULT_STATEMENTS)
                write_combined(rows, path if path.suffix == ".csv" else DEFAULT_CSV)
            st.cache_data.clear()
            st.sidebar.success(
                f"Combined {stats['final']} spend rows from {len(per_file)} files."
            )
            st.rerun()
        except Exception as exc:  # noqa: BLE001
            st.sidebar.error(f"Combine failed: {exc}")

    st.sidebar.subheader("Date range")
    preset_key = st.sidebar.selectbox(
        "Preset",
        options=list(PRESET_LABELS.keys()),
        format_func=lambda k: PRESET_LABELS[k],
        index=0,
    )
    custom_from = custom_to = None
    if preset_key == "custom":
        c1, c2 = st.sidebar.columns(2)
        with c1:
            custom_from = st.date_input("From", value=date(date.today().year, 1, 1))
        with c2:
            custom_to = st.date_input("To", value=date.today())
    date_range = resolve_ui_date_range(preset_key, custom_from, custom_to)
    if date_range.start or date_range.end:
        st.sidebar.caption(
            f"Bounds: {date_range.start or '…'} → {date_range.end or '…'}"
        )
    else:
        st.sidebar.caption("Bounds: entire dataset")

    st.sidebar.subheader("Cards")
    selected_cards = st.sidebar.multiselect(
        "Include cards",
        options=cards,
        default=cards,
        help="Leave all selected for every card.",
    )
    if not selected_cards and cards:
        st.sidebar.warning("No cards selected — treating as all cards.")
        selected_cards = list(cards)

    keep_partial = st.sidebar.toggle(
        "Keep partial edge months",
        value=False,
        help="When off, sparse first/last months are dropped (unless a date range is active).",
    )

    return {
        "path": path,
        "mtime": mtime,
        "row_count": row_count,
        "cards": cards,
        "selected_cards": selected_cards,
        "date_range": date_range,
        "keep_partial": keep_partial,
        "ranged": date_range.start is not None or date_range.end is not None,
    }


def tab_by_card(filters: dict) -> None:
    path: Path = filters["path"]
    if not path.is_file():
        st.info("Load a valid combined CSV to plot spending by card.")
        return

    c1, c2, c3 = st.columns([1, 2, 1])
    with c1:
        window = st.number_input("MA window (months)", min_value=1, value=3, step=1)
    with c2:
        title = st.text_input("Chart title (optional)", value="", key="card_title")
    with c3:
        save_path = st.text_input(
            "Save path",
            value=str(SPEND_PNG),
            key="card_save_path",
        )

    card_set = set(filters["selected_cards"]) if filters["selected_cards"] else None
    date_range: DateRange = filters["date_range"]

    try:
        months, card_names, data = load_monthly_by_card(
            path, cards=card_set, date_range=date_range
        )
        if not filters["keep_partial"] and not filters["ranged"]:
            months, data = drop_edge_cards(
                months, data, input_path=path, cards=card_set
            )
        if not months:
            st.warning("No months left to plot after filtering.")
            return

        win = int(window)
        if win > len(months):
            win = max(1, len(months))
            st.caption(f"MA window reduced to {win} (only {len(months)} month(s)).")

        chart_title = title.strip() or None
        if chart_title is None and filters["ranged"]:
            chart_title = f"Monthly spending ({date_range.label})"

        fig = plot_monthly(
            months,
            card_names,
            data,
            window=win,
            title=chart_title,
            output=None,
            show=False,
            close=False,
        )
        png = _show_fig(fig)

        totals = monthly_totals(months, card_names, data)
        total = sum(totals)
        avg = total / len(totals) if totals else 0.0

        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Total spend", f"${total:,.0f}")
        m2.metric("Monthly avg", f"${avg:,.0f}")
        m3.metric("Months", str(len(months)))
        m4.metric("Cards", str(len(card_names)))

        b1, b2 = st.columns(2)
        with b1:
            if st.button("Save PNG", key="save_card_png"):
                out = Path(save_path).expanduser()
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(png)
                st.success(f"Saved {out}")
        with b2:
            st.download_button(
                "Download PNG",
                data=png,
                file_name="monthly_spending.png",
                mime="image/png",
                key="dl_card_png",
            )

        with st.expander("Per-card totals"):
            rows = []
            for card in card_names:
                s = sum(data[m].get(card, 0.0) for m in months)
                rows.append({"card": card, "total": round(s, 2)})
            st.dataframe(rows, use_container_width=True, hide_index=True)

    except (FileNotFoundError, ValueError) as exc:
        st.error(str(exc))


def tab_by_category(filters: dict) -> None:
    path: Path = filters["path"]
    if not path.is_file():
        st.info("Load a valid combined CSV to plot spending by category.")
        return

    c1, c2, c3 = st.columns([1, 2, 2])
    with c1:
        top_n = st.number_input("Top N categories", min_value=1, value=8, step=1)
    with c2:
        mode = st.selectbox(
            "Categorization",
            options=["merchant", "bank", "raw"],
            format_func=lambda m: {
                "merchant": "Merchant rules + bank",
                "bank": "Bank only (normalized)",
                "raw": "Raw bank labels",
            }[m],
            index=0,
        )
    with c3:
        title = st.text_input("Chart title (optional)", value="", key="cat_title")

    st.caption(
        f"Core categories always shown: {', '.join(CORE_CATEGORIES)}."
    )

    save_path = st.text_input("Save path", value=str(CAT_PNG), key="cat_save_path")

    card_set = set(filters["selected_cards"]) if filters["selected_cards"] else None
    date_range: DateRange = filters["date_range"]
    use_raw = mode == "raw"
    use_rules = mode == "merchant"
    normalize = not use_raw

    try:
        rows = load_transactions(
            path,
            cards=card_set,
            normalize=normalize,
            use_merchant_rules=use_rules,
            date_range=date_range,
        )
        if not filters["keep_partial"] and not filters["ranged"]:
            rows = drop_edge_cats(rows)
        if not rows:
            st.warning("No transactions match these filters.")
            return

        always = CORE_CATEGORIES if normalize else ()
        categories, totals, months, monthly = aggregate(rows, always=always)
        if not months:
            st.warning("No months to plot.")
            return

        chart_title = title.strip() or None
        if chart_title is None and filters["ranged"]:
            chart_title = f"Spending by category ({date_range.label})"

        fig = plot_categories(
            categories,
            totals,
            months,
            monthly,
            top_n=int(top_n),
            title=chart_title,
            output=None,
            show=False,
            close=False,
        )
        png = _show_fig(fig)

        grand = sum(totals.values())
        rule_hits = getattr(load_transactions, "last_rule_hits", 0)
        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Total spend", f"${grand:,.0f}")
        m2.metric("Categories", str(len(categories)))
        m3.metric("Months", str(len(months)))
        m4.metric("Rule matches", str(rule_hits) if use_rules else "—")

        b1, b2 = st.columns(2)
        with b1:
            if st.button("Save PNG", key="save_cat_png"):
                out = Path(save_path).expanduser()
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(png)
                st.success(f"Saved {out}")
        with b2:
            st.download_button(
                "Download PNG",
                data=png,
                file_name="spending_by_category.png",
                mime="image/png",
                key="dl_cat_png",
            )

        with st.expander("Top categories"):
            ranked = sorted(totals.items(), key=lambda kv: -kv[1])
            st.dataframe(
                [{"category": c, "total": round(t, 2)} for c, t in ranked],
                use_container_width=True,
                hide_index=True,
            )

        with st.expander("Merchant rules report (bank vs refined)"):
            report = build_rule_report(path, card_set, date_range)
            bank_t = report["bank_totals"]
            ref_t = report["refined_totals"]
            all_cats = sorted(
                set(bank_t) | set(ref_t),
                key=lambda c: -(ref_t.get(c, 0) or bank_t.get(c, 0)),
            )
            compare = []
            for cat in all_cats:
                b = bank_t.get(cat, 0.0)
                r = ref_t.get(cat, 0.0)
                if b == 0 and r == 0:
                    continue
                compare.append(
                    {
                        "category": cat,
                        "bank": round(b, 2),
                        "refined": round(r, 2),
                        "delta": round(r - b, 2),
                    }
                )
            st.dataframe(compare, use_container_width=True, hide_index=True)
            st.caption(f"Rule matches: {report['rule_hits']}")
            st.markdown("**Top reclassifications**")
            st.dataframe(
                [
                    {
                        "from": t["from"],
                        "to": t["to"],
                        "count": t["count"],
                        "dollars": round(t["dollars"], 2),
                    }
                    for t in report["transitions"][:25]
                ],
                use_container_width=True,
                hide_index=True,
            )

    except (FileNotFoundError, ValueError) as exc:
        st.error(str(exc))


def main() -> None:
    st.set_page_config(
        page_title="Budget App",
        page_icon="💳",
        layout="wide",
        initial_sidebar_state="expanded",
    )
    st.title("Budget App")
    st.caption("Credit card spending — by card and by category")

    filters = sidebar_filters()

    path = filters["path"]
    if path.is_file() and filters["row_count"]:
        st.caption(
            f"**{path}** · {filters['row_count']:,} transactions · "
            f"cards: {', '.join(filters['cards']) or '—'}"
        )
    elif not path.is_file():
        st.warning(
            "No combined CSV found. Drop statements in `data/statements/` "
            "and click **Recombine** in the sidebar, or run "
            "`python3 combine_statements.py`."
        )

    tab_card, tab_cat = st.tabs(["By card", "By category"])
    with tab_card:
        tab_by_card(filters)
    with tab_cat:
        tab_by_category(filters)


if __name__ == "__main__":
    main()
