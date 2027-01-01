#!/usr/bin/env python3
"""Interactive budget dashboard (Streamlit).

Run:
    streamlit run app.py

Visitors select the CSV files from one statements folder. This browser
keeps a copy so the next visit opens the charts. Nothing is written to
server disk.
"""

from __future__ import annotations

from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path

import streamlit as st

from date_ranges import DateRange, resolve_date_range, resolve_preset
from decisions import (
    decision_for,
    empty_decisions,
    remove_decision,
    set_series_decision,
)
from flow import build_flow_model
from import_mapping import (
    NONE_LABEL,
    FileMapping,
    account_name_from_filename,
    import_statement_files,
    mapping_is_complete,
    suggest_columns,
)
from plot_categories import (
    CORE_CATEGORIES,
    aggregate,
    build_rule_report,
    categories_rolled_into_other,
    drop_edge_partial_months as drop_edge_cats,
    load_transactions,
)
from plot_spending import (
    drop_edge_partial_months as drop_edge_cards,
    load_monthly_by_card,
    monthly_totals,
)
from plotly_categories import plot_categories_plotly, plot_category_averages_plotly
from plotly_spending import plot_monthly_plotly
from repeating import (
    INCOMING,
    detect_series,
    list_series,
    repayment_suggestions,
    saved_rule_id,
    series_line,
    series_rule_label,
    share_label,
)
from statement_memory import bump_memory_revision, sync_statement_memory

PRESET_LABELS = {
    "all": "All time",
    "last_month": "Last month",
    "last_3_months": "Last 3 months",
    "ytd": "Year to date",
    "last_year": "Last year",
    "custom": "Custom",
}

PAGES = ("By category", "By card", "Category averages", "Statements")


def _show_plotly(fig, *, key: str) -> bytes | None:
    """Render interactive Plotly chart; return PNG bytes if kaleido is available."""
    st.plotly_chart(fig, use_container_width=True, key=key)
    st.caption("Hover for details · use the toolbar to zoom, pan, or download the chart.")
    try:
        return fig.to_image(format="png", scale=2)
    except Exception:
        return None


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


def sidebar_nav() -> str:
    st.sidebar.markdown("### Budget")
    if "nav_page" not in st.session_state:
        st.session_state["nav_page"] = "By category"
    page = st.sidebar.radio("Page", PAGES, key="nav_page", label_visibility="collapsed")
    st.sidebar.divider()
    return page


def _statement_rows() -> list[dict]:
    files = st.session_state.get("statement_files") or []
    if not files:
        return []
    overrides = st.session_state.get("manual_maps") or {}
    result = import_statement_files(
        [(item["name"], item["data"]) for item in files],
        overrides=overrides,
    )
    st.session_state["import_result"] = result
    return [asdict(tx) for tx in result.transactions]


def chart_filters(rows: list[dict]) -> dict:
    st.sidebar.header("Chart filters")
    cards = sorted({(row.get("card") or "").strip() for row in rows if row.get("card")})
    card_sig = tuple(cards)
    if st.session_state.get("_cards_sig") != card_sig:
        st.session_state["chart_cards"] = cards
        st.session_state["_cards_sig"] = card_sig

    st.sidebar.subheader("Date range")
    preset_key = st.sidebar.selectbox(
        "Preset",
        options=list(PRESET_LABELS.keys()),
        format_func=lambda k: PRESET_LABELS[k],
        index=0,
        key="chart_date_preset",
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
        key="chart_cards",
    )
    if not selected_cards and cards:
        st.sidebar.warning("No cards selected — treating as all cards.")
        selected_cards = list(cards)

    keep_partial = st.sidebar.toggle(
        "Keep partial edge months",
        value=False,
        key="chart_keep_partial",
    )

    return {
        "rows": rows,
        "row_count": len(rows),
        "cards": cards,
        "selected_cards": selected_cards,
        "date_range": date_range,
        "keep_partial": keep_partial,
        "ranged": date_range.start is not None or date_range.end is not None,
    }


def _column_options(headers: list[str]) -> list[str]:
    return [NONE_LABEL, *headers]


def _pick(label: str, headers: list[str], current: str | None, key: str) -> str | None:
    opts = _column_options(headers)
    idx = 0
    if current and current in headers:
        idx = opts.index(current)
    choice = st.selectbox(label, options=opts, index=idx, key=key)
    return None if choice == NONE_LABEL else choice


def _records_from_upload(uploaded) -> list[dict]:
    seen: dict[str, int] = {}
    records = []
    for item in uploaded:
        name = item.name
        if name in seen:
            seen[name] += 1
            path = Path(name)
            name = f"{path.stem} ({seen[name]}){path.suffix}"
        else:
            seen[name] = 1
        records.append({"name": name, "data": item.getvalue()})
    return records


def _merge_statement_files(previous: list[dict], incoming: list[dict]) -> list[dict]:
    """Add new files. A file with the same name replaces that one only."""
    incoming_by_name = {row["name"]: row for row in incoming}
    merged: list[dict] = []
    seen: set[str] = set()
    for row in previous:
        name = row["name"]
        merged.append(incoming_by_name.get(name, row))
        seen.add(name)
    for row in incoming:
        if row["name"] not in seen:
            merged.append(row)
            seen.add(row["name"])
    return merged


def _remember_uploads(uploaded) -> bool:
    """Add the uploader's files to the ones already open. Returns True if anything changed."""
    incoming = _records_from_upload(uploaded)
    previous = list(st.session_state.get("statement_files") or [])
    records = _merge_statement_files(previous, incoming)
    changed = [(row["name"], row["data"]) for row in records] != [
        (row["name"], row["data"]) for row in previous
    ]
    st.session_state["statement_files"] = records
    kept = {record["name"] for record in records}
    manual = st.session_state.get("manual_maps") or {}
    st.session_state["manual_maps"] = {
        name: mapping for name, mapping in manual.items() if name in kept
    }
    if changed:
        bump_memory_revision(st.session_state)
        st.session_state["upload_nonce"] = int(st.session_state.get("upload_nonce", 0)) + 1
    return changed


def _mapping_editor(
    name: str,
    headers: list[str],
    suggested: FileMapping | None = None,
) -> None:
    """Ask which column is the date, the description, and the amount."""
    if suggested is None:
        suggested_mode, suggested_cols = suggest_columns(headers)
        suggested = FileMapping(
            card=account_name_from_filename(name) or "",
            amount_mode=suggested_mode,
            columns=suggested_cols,
            spend_only=True,
        )
    existing: FileMapping | None = (st.session_state.get("manual_maps") or {}).get(name)
    base = existing or suggested
    amount_mode = st.radio(
        "Amount mode",
        options=["single", "debit_credit"],
        format_func=lambda mode: (
            "Single amount column" if mode == "single" else "Debit + Credit columns"
        ),
        index=0 if base.amount_mode == "single" else 1,
        horizontal=True,
        key=f"man_mode_{name}",
    )
    current_cols = base.columns
    col_l, col_r = st.columns(2)
    with col_l:
        transaction_date = _pick(
            "Transaction date *",
            headers,
            current_cols.get("transaction_date"),
            f"man_td_{name}",
        )
        posted_date = _pick(
            "Posted date",
            headers,
            current_cols.get("posted_date"),
            f"man_pd_{name}",
        )
        description = _pick(
            "Description / merchant *",
            headers,
            current_cols.get("description"),
            f"man_desc_{name}",
        )
        category = _pick(
            "Category",
            headers,
            current_cols.get("category"),
            f"man_cat_{name}",
        )
    with col_r:
        if amount_mode == "single":
            amount_col = _pick(
                "Amount *",
                headers,
                current_cols.get("amount"),
                f"man_amt_{name}",
            )
            debit_col = credit_col = None
        else:
            amount_col = None
            debit_col = _pick(
                "Debit", headers, current_cols.get("debit"), f"man_deb_{name}"
            )
            credit_col = _pick(
                "Credit", headers, current_cols.get("credit"), f"man_cred_{name}"
            )
        card_last4 = _pick(
            "Card last 4",
            headers,
            current_cols.get("card_last4"),
            f"man_l4_{name}",
        )
    account_default = (base.card or "").strip() or account_name_from_filename(name) or "Account"
    account = st.text_input(
        "Account name",
        value=account_default,
        key=f"man_acct_{name}",
    )
    spend_only = st.checkbox(
        "Spend only (drop amount ≤ 0)",
        value=base.spend_only,
        key=f"man_spend_{name}",
    )
    invert_amount = st.checkbox(
        "Invert amount sign (purchases are negative in the file)",
        value=base.invert_amount,
        key=f"man_inv_{name}",
    )
    draft = FileMapping(
        card=(account or "").strip() or "Account",
        amount_mode=amount_mode,
        columns={
            "transaction_date": transaction_date,
            "posted_date": posted_date,
            "description": description,
            "amount": amount_col,
            "debit": debit_col,
            "credit": credit_col,
            "category": category,
            "card_last4": card_last4,
        },
        spend_only=spend_only,
        invert_amount=invert_amount,
    )
    if mapping_is_complete(draft):
        if st.button("Use this file", type="primary", key=f"man_apply_{name}"):
            manual = dict(st.session_state.get("manual_maps") or {})
            manual[name] = draft
            st.session_state["manual_maps"] = manual
            bump_memory_revision(st.session_state)
            st.rerun()
    else:
        st.caption("Map a date, a description, and an amount (or debit/credit).")


def _go_to_statements() -> None:
    st.session_state["nav_page"] = "Statements"


def _shift_months(day: date, months: int) -> date:
    month_index = day.month - 1 + months
    year = day.year + month_index // 12
    month = month_index % 12 + 1
    if month == 12:
        following = date(year + 1, 1, 1)
    else:
        following = date(year, month + 1, 1)
    last_day = (following - timedelta(days=1)).day
    return date(year, month, min(day.day, last_day))


def _latest_transaction_date(rows: list[dict]) -> date | None:
    latest: date | None = None
    for row in rows:
        raw = str(row.get("transaction_date") or "")[:10]
        try:
            current = date.fromisoformat(raw)
        except ValueError:
            continue
        if latest is None or current > latest:
            latest = current
    return latest


def _format_long_date(day: date) -> str:
    return f"{day.strftime('%B')} {day.day}, {day.year}"


def _show_data_freshness(rows: list[dict]) -> None:
    latest = _latest_transaction_date(rows)
    if latest is None:
        return
    stale = latest < _shift_months(date.today(), -2)
    note = ""
    if stale:
        note = (
            '<p class="as-of-stale">More than two months old. '
            "Upload a newer statement if you have one.</p>"
        )
    st.markdown(
        f'<p class="as-of">Loading data up to {_format_long_date(latest)}</p>{note}',
        unsafe_allow_html=True,
    )


def page_title() -> None:
    st.markdown(
        """
        <div class="title-page">
          <h1>Understanding<br>your spending.</h1>
          <p>Credit and debit cards, in one chart.</p>
        </div>
        """,
        unsafe_allow_html=True,
    )
    if st.button("Get started", type="primary", key="get_started"):
        st.session_state["show_upload"] = True
        st.rerun()


def page_upload() -> None:
    st.markdown(
        """
        <div class="upload-page">
          <h1>Upload any of your statements.</h1>
          <p class="lede">A credit or debit card CSV is enough. Several files are fine. Columns are guessed, and you’re asked only if a file can’t be read.</p>
          <ul>
            <li><strong>Stays in this browser.</strong> Nothing is stored on the server, and the files are not kept in a cookie.</li>
            <li><strong>Opens next time.</strong> This browser brings the chart back on its own. Forget the copy from Statements.</li>
            <li><strong>This browser only.</strong> Anyone who uses it can open the app and see the statements.</li>
          </ul>
        </div>
        """,
        unsafe_allow_html=True,
    )
    nonce = st.session_state.get("upload_nonce", 0)
    uploaded = st.file_uploader(
        "Credit card or debit card statements",
        type=["csv"],
        accept_multiple_files=True,
        key=f"statement_upload_{nonce}",
        label_visibility="collapsed",
        help="These are added to any statements already open.",
    )
    _memory_problem()
    if uploaded:
        _remember_uploads(uploaded)
        st.session_state["open_category"] = True
        st.rerun()


def page_welcome() -> None:
    """Title page, then the upload page. Charts open once files are in the browser."""
    if not st.session_state.get("show_upload"):
        page_title()
        return
    page_upload()


def _memory_problem() -> None:
    message = st.session_state.get("memory_error")
    if message:
        st.caption(message)


def _forget_saved_statements() -> None:
    nonce = st.session_state.get("upload_nonce", 0)
    st.session_state.pop("statement_files", None)
    st.session_state.pop("manual_maps", None)
    st.session_state.pop("import_result", None)
    st.session_state["upload_nonce"] = nonce + 1
    st.session_state["forget_memory"] = True
    st.session_state["memory_checked"] = True
    st.session_state["show_upload"] = False
    st.session_state.pop("memory_error", None)


def _add_statements_uploader() -> None:
    """Add CSVs to the statements already open. Does not replace them."""
    nonce = st.session_state.get("upload_nonce", 0)
    with st.expander("Add statements"):
        st.caption("Added to the ones already open, and kept in this browser.")
        uploaded = st.file_uploader(
            "Add statements",
            type=["csv"],
            accept_multiple_files=True,
            key=f"statement_upload_{nonce}",
            label_visibility="collapsed",
            help="New files are added. A file with the same name replaces that one.",
        )
        if uploaded and _remember_uploads(uploaded):
            st.rerun()


def page_statements() -> None:
    st.header("Statements")
    st.caption(
        "Add files, or correct a column guess. "
        "A copy stays in this browser until you forget it. "
        "Anyone using this browser can open the app and see those statements."
    )

    nonce = st.session_state.get("upload_nonce", 0)
    uploaded = st.file_uploader(
        "Add statements",
        type=["csv"],
        accept_multiple_files=True,
        key=f"add_statements_{nonce}",
        help="New files are added to the ones already saved. A file with the same name replaces that one.",
    )
    if uploaded and _remember_uploads(uploaded):
        st.rerun()

    files = st.session_state.get("statement_files") or []
    if files and st.button("Forget saved statements"):
        _forget_saved_statements()
        st.rerun()
    _memory_problem()
    if (
        files
        and not st.session_state.get("memory_error")
        and not st.session_state.get("forget_memory")
        and "memory_revision_saved" in st.session_state
        and st.session_state.get("memory_revision")
        == st.session_state.get("memory_revision_saved")
    ):
        st.caption("This browser will open these files next time.")

    if not files:
        st.info("No files yet. Select the CSVs from your statements folder to see the charts.")
        return

    _statement_rows()
    result = st.session_state.get("import_result")
    if result is None:
        return

    stats = result.stats
    st.subheader("What was read")
    st.write(
        f"**{stats['final']:,}** transactions from **{stats['recognized']}** "
        f"file{'s' if stats['recognized'] != 1 else ''}"
        + (
            f" · {stats['duplicates_removed']:,} overlapping rows removed"
            if stats["duplicates_removed"]
            else ""
        )
    )
    recognized = [report for report in result.reports if report.status == "recognized"]
    if recognized:
        st.dataframe(
            [
                {
                    "file": report.name,
                    "account": ", ".join(report.accounts) or "—",
                    "rows": report.rows_kept,
                    "columns": report.columns_used,
                }
                for report in recognized
            ],
            use_container_width=True,
            hide_index=True,
        )
        st.caption("Columns were guessed. Change one below if a file looks wrong.")
        edit_names = [report.name for report in recognized]
        editing = st.selectbox(
            "Edit columns",
            options=["—"] + edit_names,
            key="edit_choice",
        )
        if editing != "—":
            chosen = next(report for report in recognized if report.name == editing)
            _mapping_editor(chosen.name, chosen.headers, chosen.mapping)

    empty = [report for report in result.reports if report.status == "empty"]
    if empty:
        st.caption(
            "Skipped empty files: " + ", ".join(report.name for report in empty)
        )

    skipped = [
        report for report in result.reports if report.status in {"unrecognized", "error"}
    ]
    if not skipped:
        return

    st.subheader("Couldn't read")
    for report in skipped:
        if report.status == "error":
            st.error(f"{report.name}: {report.message}")
            continue
        with st.expander(report.name, expanded=True):
            st.caption(report.message)
            if report.headers:
                st.caption("Columns: " + " · ".join(report.headers))
                _mapping_editor(report.name, report.headers, report.mapping)


def tab_by_card(filters: dict) -> None:
    if not filters["rows"]:
        st.info("No statements yet. Open **Statements** and select your CSV files.")
        return

    c1, c2 = st.columns([1, 2])
    with c1:
        window = st.number_input("MA window (months)", min_value=1, value=3, step=1)
    with c2:
        title = st.text_input("Chart title (optional)", value="", key="card_title")

    card_set = set(filters["selected_cards"]) if filters["selected_cards"] else None
    date_range: DateRange = filters["date_range"]

    try:
        months, card_names, data = load_monthly_by_card(
            rows=filters["rows"],
            cards=card_set,
            date_range=date_range,
            drop_venmo_paybacks=False,
        )
        if not filters["keep_partial"] and not filters["ranged"]:
            months, data = drop_edge_cards(
                months, data, rows=filters["rows"], cards=card_set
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

        fig = plot_monthly_plotly(
            months,
            card_names,
            data,
            window=win,
            title=chart_title,
        )
        png = _show_plotly(fig, key="card_plotly")

        totals = monthly_totals(months, card_names, data)
        total = sum(totals)
        avg = total / len(totals) if totals else 0.0

        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Total spend", f"${total:,.0f}")
        m2.metric("Monthly avg", f"${avg:,.0f}")
        m3.metric("Months", str(len(months)))
        m4.metric("Cards", str(len(card_names)))

        if png:
            st.download_button(
                "Download PNG",
                data=png,
                file_name="monthly_spending.png",
                mime="image/png",
                key="dl_card_png",
            )
        else:
            st.caption("Use the camera icon on the chart to download an image.")

        with st.expander("Per-card totals"):
            rows = []
            for card in card_names:
                s = sum(data[m].get(card, 0.0) for m in months)
                rows.append({"card": card, "total": round(s, 2)})
            st.dataframe(rows, use_container_width=True, hide_index=True)

    except (FileNotFoundError, ValueError) as exc:
        st.error(str(exc))


def tab_by_category(filters: dict) -> None:
    if not filters["rows"]:
        st.info("No statements yet. Open **Statements** and select your CSV files.")
        return

    c1, c2 = st.columns([2, 2])
    with c1:
        mode = st.selectbox(
            "Categorization",
            options=["merchant", "bank", "raw"],
            format_func=lambda m: {
                "merchant": "Merchant rules + bank",
                "bank": "Bank only (normalized)",
                "raw": "Raw bank labels",
            }[m],
            index=0,
            key="cat_mode",
        )
    with c2:
        title = st.text_input("Chart title (optional)", value="", key="cat_title")

    st.caption(
        f"Core categories always shown as their own series: {', '.join(CORE_CATEGORIES)}. "
        "Everything else beyond the named-count limit is rolled into Other."
    )

    card_set = set(filters["selected_cards"]) if filters["selected_cards"] else None
    date_range: DateRange = filters["date_range"]
    use_raw = mode == "raw"
    use_rules = mode == "merchant"
    normalize = not use_raw

    try:
        rows = load_transactions(
            rows=filters["rows"],
            cards=card_set,
            normalize=normalize,
            use_merchant_rules=use_rules,
            date_range=date_range,
            drop_venmo_paybacks=False,
            decisions=_decision_store(),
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

        n_cats = max(len(categories), 1)
        default_n = min(8, n_cats)
        top_n = st.slider(
            "Named categories (rest → Other)",
            min_value=1,
            max_value=n_cats,
            value=default_n,
            step=1,
            key="cat_top_n_slider",
            help=(
                "How many categories to show by name. "
                f"Core ({', '.join(CORE_CATEGORIES)}) stay named; "
                "smaller ones roll into Other."
            ),
        )

        named, remainder, other_detail = categories_rolled_into_other(
            categories, totals, int(top_n), always=always
        )
        other_total = sum(float(r["total"]) for r in other_detail)

        chart_title = title.strip() or None
        if chart_title is None and filters["ranged"]:
            chart_title = f"Spending by category ({date_range.label})"

        fig = plot_categories_plotly(
            categories,
            totals,
            months,
            monthly,
            top_n=int(top_n),
            title=chart_title,
        )
        png = _show_plotly(fig, key="cat_plotly")

        grand = sum(totals.values())
        rule_hits = getattr(load_transactions, "last_rule_hits", 0)
        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Total spend", f"${grand:,.0f}")
        m2.metric("Named / total cats", f"{len(named)} / {len(categories)}")
        m3.metric("In Other", f"{len(remainder)} · ${other_total:,.0f}")
        m4.metric("Rule matches", str(rule_hits) if use_rules else "—")

        if png:
            st.download_button(
                "Download PNG",
                data=png,
                file_name="spending_by_category.png",
                mime="image/png",
                key="dl_cat_png",
            )
        else:
            st.caption("Use the camera icon on the chart to download an image.")

        with st.expander(
            f"Categories rolled into Other ({len(remainder)})",
            expanded=bool(remainder),
        ):
            if not remainder:
                st.caption(
                    "Nothing is in Other — every category is shown by name "
                    f"at the current setting ({top_n})."
                )
            else:
                st.caption(
                    f"These {len(remainder)} categories are combined into the Other bar "
                    f"(${other_total:,.2f} total). Increase the slider to name more of them."
                )
                st.dataframe(
                    other_detail,
                    use_container_width=True,
                    hide_index=True,
                )
            st.markdown("**Named on chart**")
            st.write(", ".join(named) if named else "—")

        with st.expander("All categories (by total)"):
            ranked = sorted(totals.items(), key=lambda kv: -kv[1])
            st.dataframe(
                [
                    {
                        "category": c,
                        "total": round(t, 2),
                        "on_chart": "named" if c in named else "in Other",
                    }
                    for c, t in ranked
                ],
                use_container_width=True,
                hide_index=True,
            )

        with st.expander("Merchant rules report (bank vs refined)"):
            report = build_rule_report(
                cards=card_set,
                date_range=date_range,
                rows=filters["rows"],
                drop_venmo_paybacks=False,
            )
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


def tab_category_averages(filters: dict) -> None:
    """Average monthly spend by category (period total ÷ months)."""
    if not filters["rows"]:
        st.info("No statements yet. Open **Statements** and select your CSV files.")
        return

    c1, c2 = st.columns([2, 2])
    with c1:
        mode = st.selectbox(
            "Categorization",
            options=["merchant", "bank", "raw"],
            format_func=lambda m: {
                "merchant": "Merchant rules + bank",
                "bank": "Bank only (normalized)",
                "raw": "Raw bank labels",
            }[m],
            index=0,
            key="avg_mode",
        )
    with c2:
        title = st.text_input("Chart title (optional)", value="", key="avg_title")

    st.caption(
        "Average = category total ÷ number of months in the selected date range "
        "(months with $0 still count). "
        f"Core categories always shown: {', '.join(CORE_CATEGORIES)}."
    )

    card_set = set(filters["selected_cards"]) if filters["selected_cards"] else None
    date_range: DateRange = filters["date_range"]
    use_raw = mode == "raw"
    use_rules = mode == "merchant"
    normalize = not use_raw

    try:
        rows = load_transactions(
            rows=filters["rows"],
            cards=card_set,
            normalize=normalize,
            use_merchant_rules=use_rules,
            date_range=date_range,
            drop_venmo_paybacks=False,
            decisions=_decision_store(),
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

        n_months = len(months)
        averages = {c: totals.get(c, 0.0) / n_months for c in categories}
        n_cats = max(len(categories), 1)
        default_n = min(8, n_cats)
        top_n = st.slider(
            "Named categories (rest → Other)",
            min_value=1,
            max_value=n_cats,
            value=default_n,
            step=1,
            key="avg_top_n_slider",
            help="How many categories to show by name; the rest fold into Other.",
        )

        named, remainder, other_detail = categories_rolled_into_other(
            categories, averages, int(top_n), always=always
        )
        # Show period totals in the Other table for clarity
        other_detail_totals = [
            {
                "category": r["category"],
                "avg_per_month": r["total"],
                "period_total": round(totals.get(str(r["category"]), 0.0), 2),
            }
            for r in other_detail
        ]
        other_total = sum(float(r["period_total"]) for r in other_detail_totals)

        chart_title = title.strip() or None
        if chart_title is None and filters["ranged"]:
            chart_title = f"Average monthly spend by category ({date_range.label})"

        fig = plot_category_averages_plotly(
            categories,
            totals,
            months,
            monthly,
            top_n=int(top_n),
            title=chart_title,
        )
        png = _show_plotly(fig, key="avg_plotly")

        grand = sum(totals.values())
        grand_avg = grand / n_months
        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Total spend", f"${grand:,.0f}")
        m2.metric("Avg / month (all)", f"${grand_avg:,.0f}")
        m3.metric("Named / total cats", f"{len(named)} / {len(categories)}")
        m4.metric("In Other", f"{len(remainder)} · ${other_total:,.0f}")

        if png:
            st.download_button(
                "Download PNG",
                data=png,
                file_name="category_averages.png",
                mime="image/png",
                key="dl_avg_png",
            )
        else:
            st.caption("Use the camera icon on the chart to download an image.")

        with st.expander(
            f"Categories rolled into Other ({len(remainder)})",
            expanded=bool(remainder),
        ):
            if not remainder:
                st.caption("Nothing is in Other at the current named-category setting.")
            else:
                st.caption(
                    f"${other_total:,.2f} period total folded into Other. "
                    "Raise the slider to promote categories onto the chart by name."
                )
                st.dataframe(
                    other_detail_totals,
                    use_container_width=True,
                    hide_index=True,
                )
            st.markdown("**Named on chart**")
            st.write(", ".join(named) if named else "—")

        with st.expander("Average monthly spend by category"):
            ranked = sorted(averages.items(), key=lambda kv: -kv[1])
            st.dataframe(
                [
                    {
                        "category": c,
                        "avg_per_month": round(a, 2),
                        "period_total": round(totals.get(c, 0.0), 2),
                        "on_chart": "named" if c in named else "in Other",
                    }
                    for c, a in ranked
                ],
                use_container_width=True,
                hide_index=True,
            )

    except (FileNotFoundError, ValueError) as exc:
        st.error(str(exc))


def _unread_reports():
    result = st.session_state.get("import_result")
    if result is None:
        return []
    return [
        report
        for report in result.reports
        if report.status in {"unrecognized", "error"}
    ]


def main() -> None:
    st.set_page_config(
        page_title="Spending",
        page_icon="💳",
        layout="wide",
        initial_sidebar_state="collapsed",
    )
    st.markdown(
        """
        <style>
          .title-page { padding: 14vh 0 0.4rem; max-width: 44rem; }
          .title-page h1 {
            font-size: clamp(3rem, 8vw, 4.8rem);
            line-height: 0.96;
            font-weight: 600;
            letter-spacing: -0.045em;
            margin: 0 0 1.1rem;
          }
          .title-page p {
            color: #9aa6b2;
            font-size: 1.25rem;
            margin: 0;
          }
          .upload-page { padding: 7vh 0 0.2rem; max-width: 38rem; }
          .upload-page h1 {
            font-size: clamp(2rem, 5vw, 2.7rem);
            line-height: 1.12;
            font-weight: 600;
            letter-spacing: -0.03em;
            margin: 0 0 0.75rem;
          }
          .upload-page .lede {
            color: #9aa6b2;
            font-size: 1.05rem;
            line-height: 1.45;
            margin: 0 0 1.35rem;
          }
          .upload-page ul { list-style: none; padding: 0; margin: 0; }
          .upload-page li {
            color: #c5ced8;
            line-height: 1.45;
            margin: 0 0 0.85rem;
          }
          .upload-page li strong { color: #e7ecf3; font-weight: 600; }
          .as-of {
            color: #9aa6b2;
            font-size: 0.98rem;
            margin: 0 0 0.2rem;
          }
          .as-of-stale {
            color: #e7c27a;
            font-size: 0.92rem;
            margin: 0 0 0.85rem;
          }
          iframe.stCustomComponentV1 {
            height: 0 !important;
            min-height: 0 !important;
            border: 0 !important;
          }
          div[data-testid="stElementContainer"]:has(iframe.stCustomComponentV1) {
            margin: 0 !important;
            padding: 0 !important;
            min-height: 0 !important;
            height: 0 !important;
            overflow: hidden !important;
          }
        </style>
        """,
        unsafe_allow_html=True,
    )
    sync_statement_memory()

    files = st.session_state.get("statement_files") or []
    if not files:
        page_welcome()
        return

    if st.session_state.pop("open_category", False):
        parsed = _statement_rows()
        st.session_state["nav_page"] = "By category" if parsed else "Statements"

    page = sidebar_nav()

    if page == "Statements":
        page_statements()
        return

    rows = _statement_rows()
    if not rows:
        st.info("No spending yet. Open **Statements** to choose the columns.")
        page_statements()
        return

    filters = chart_filters(rows)
    _memory_problem()
    unread = _unread_reports()
    if unread:
        names = ", ".join(report.name for report in unread)
        st.warning(f"Couldn’t read {names}.")
        st.button("Fix those files", on_click=_go_to_statements)

    _show_data_freshness(rows)
    _add_statements_uploader()
    if page == "By card":
        st.header("Spending by card")
    elif page == "By category":
        st.header("Spending by category")
    else:
        st.header("Category averages")
    noun = "transaction" if filters["row_count"] == 1 else "transactions"
    st.caption(
        f"{filters['row_count']:,} {noun} · "
        f"cards: {', '.join(filters['cards']) or '—'}"
    )

    if page == "By card":
        tab_by_card(filters)
    elif page == "By category":
        tab_by_category(filters)
    else:
        tab_category_averages(filters)

    repeating_payments_block(rows)


def _decision_store() -> dict:
    """The visitor's decisions, kept for this session.

    The web app keeps these in the browser and lets them travel in a downloaded
    file; this side keeps them in the session, with the same shape, so the same
    rule means the same thing in both.
    """
    if "decisions" not in st.session_state:
        st.session_state["decisions"] = empty_decisions()
    return st.session_state["decisions"]


def _flows_for(rows: list[dict]):
    """Every row's flow, with the visitor's own answer taking part."""
    decisions = _decision_store()
    return build_flow_model(rows, flow_for=lambda row: decision_for(decisions, row)["flow"])


def repeating_payments_block(rows: list[dict]) -> None:
    """The payments that come back every month, and the way to file one.

    Mirrors the web app's "Repeating payments" list. A series is one payee, one
    amount and one day of the month, so filing the rent does not file every
    other Venmo send — which is the whole reason this exists.

    Money coming in is on the list only when it looks like a repayment: the
    roommate's half of the rent is worth filing, a paycheque is not.
    """
    flows = _flows_for(rows)
    series = detect_series(rows, flow_for=lambda row: flows.flow_for(row))
    decisions = _decision_store()
    shown = list_series(series, decisions)
    st.divider()
    st.subheader("Repeating payments")
    if not shown:
        st.caption(
            "No repeating payments yet. Upload a few months of statements and a payment "
            "that comes back every month shows up here."
        )
        return
    hints = {entry["series"]["id"]: entry for entry in repayment_suggestions(series)}
    st.caption(
        "Tap one to give it a category. It is not every charge from that payee — "
        "just this payment."
    )
    labels = [series_line(entry) for entry in shown]
    chosen = st.radio(
        "Repeating payment",
        options=range(len(shown)),
        format_func=lambda index: labels[index],
        key="repeating_pick",
        label_visibility="collapsed",
    )
    entry = shown[chosen]
    rule_id = saved_rule_id(decisions, entry)
    rule = decisions["series"].get(rule_id, {}) if rule_id else {}
    current = rule.get("category", "")
    incoming = entry.get("direction") == INCOMING
    if incoming:
        _repayment_controls(entry, decisions, rule_id, rule, hints.get(entry["id"]))
        return
    categories = ["No category", *CORE_CATEGORIES, "Rent", "Utilities", "Venmo & Zelle", "Checks", "Other"]
    if current and current not in categories:
        categories.insert(1, current)
    picked = st.selectbox(
        "Category for this payment",
        options=categories,
        index=categories.index(current) if current in categories else 0,
        key=f"repeating_category_{entry['id']}",
    )
    left, right = st.columns([1, 1])
    with left:
        if st.button("File this payment", type="primary", use_container_width=True):
            next_decisions = set_series_decision(
                decisions, entry, {"category": "" if picked == "No category" else picked}
            )
            st.session_state["decisions"] = next_decisions
            st.success(
                f"{series_rule_label(entry)} is {picked} from now on."
                if picked != "No category"
                else f"{series_rule_label(entry)} is not filed."
            )
            st.rerun()
    with right:
        if rule_id and st.button("Stop filing it", use_container_width=True):
            st.session_state["decisions"] = remove_decision(decisions, "series", rule_id)
            st.rerun()
    st.caption(
        f"Filed now: {current}." if current else "Not filed yet — it is counted under "
        "whatever its merchant rule says."
    )


def _repayment_controls(entry: dict, decisions: dict, rule_id: str, rule: dict, hint: dict | None) -> None:
    """What an incoming series pays back.

    Money coming back is not filed under a category of its own: it comes off the
    bill it pays for. The suggestion is offered, never applied — the visitor may
    well be paying that money back out again, and only they know.
    """
    categories = ["No category", *CORE_CATEGORIES, "Rent", "Utilities", "Venmo & Zelle", "Checks", "Other"]
    repays = rule.get("repaymentFor", "") if rule.get("flow") == "repayment" else ""
    if repays and repays not in categories:
        categories.insert(1, repays)
    if hint and not repays:
        st.caption(
            f"Looks like {share_label(hint['share'])} of {hint['bill']['payee']}."
        )
    picked = st.selectbox(
        "What it pays back",
        options=categories,
        index=categories.index(repays) if repays in categories else 0,
        key=f"repayment_target_{entry['id']}",
    )
    left, right = st.columns([1, 1])
    with left:
        if st.button("File this repayment", type="primary", use_container_width=True):
            if picked == "No category":
                st.warning("Pick what this money pays back.")
            else:
                st.session_state["decisions"] = set_series_decision(
                    decisions,
                    entry,
                    {"category": "", "flow": "repayment", "repaymentFor": picked},
                )
                st.success(f"{series_rule_label(entry)} is a repayment for {picked} from now on.")
                st.rerun()
    with right:
        if rule_id and st.button("Stop filing it", use_container_width=True):
            st.session_state["decisions"] = remove_decision(decisions, "series", rule_id)
            st.rerun()
    st.caption(
        f"Filed now: repayment for {repays}." if repays else "Not filed yet — it counts as income."
    )


if __name__ == "__main__":
    main()
