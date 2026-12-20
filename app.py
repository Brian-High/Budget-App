#!/usr/bin/env python3
"""Interactive budget dashboard (Streamlit).

Run:
    streamlit run app.py
"""

from __future__ import annotations

from datetime import date
from pathlib import Path

import streamlit as st

from combine_statements import infer_card_from_filename, write_combined
from date_ranges import DateRange, resolve_date_range, resolve_preset
from import_mapping import (
    DEFAULT_COMBINED,
    DEFAULT_MAPPINGS_PATH,
    DEFAULT_STATEMENTS,
    KNOWN_CARDS,
    NONE_LABEL,
    MappingDef,
    combine_with_mappings,
    coverage_summary,
    create_mapping,
    ensure_seed_mappings,
    file_mapping_from_def,
    list_statement_files,
    load_mappings,
    mapping_def_is_complete,
    parse_file_with_mapping,
    save_mappings,
    short_fingerprint,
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
    list_cards as list_cards_spend,
    load_monthly_by_card,
    monthly_totals,
)
from plotly_categories import plot_categories_plotly, plot_category_averages_plotly
from plotly_spending import plot_monthly_plotly

ROOT = Path(__file__).resolve().parent
DEFAULT_CSV = DEFAULT_COMBINED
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

PAGES = ("Import & map", "By card", "By category", "Category averages")


def _show_plotly(fig, *, key: str) -> bytes | None:
    """Render interactive Plotly chart; return PNG bytes if kaleido is available."""
    st.plotly_chart(fig, use_container_width=True, key=key)
    st.caption("Hover for details · use the toolbar to zoom, pan, or download the chart.")
    try:
        return fig.to_image(format="png", scale=2)
    except Exception:
        return None


@st.cache_data(show_spinner=False)
def _cached_cards(path_str: str, mtime: float) -> list[str]:
    return list_cards_spend(Path(path_str))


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


def sidebar_nav() -> str:
    st.sidebar.title("Budget App")
    page = st.sidebar.radio("Page", PAGES, index=0)
    st.sidebar.divider()
    return page


def chart_filters() -> dict:
    st.sidebar.header("Chart filters")

    csv_path = st.sidebar.text_input(
        "Combined CSV path",
        value=str(DEFAULT_CSV),
        key="combined_csv_path",
    )
    path = Path(csv_path).expanduser()
    if not path.is_file():
        st.sidebar.error("CSV not found — use Import & map to combine first.")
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

    if st.sidebar.button("↻ Reload data", use_container_width=True):
        st.cache_data.clear()
        st.rerun()

    if st.sidebar.button("Quick recombine (saved maps)", use_container_width=True):
        try:
            store = load_mappings()
            with st.spinner("Combining…"):
                rows, per_file, stats, warnings = combine_with_mappings(
                    DEFAULT_STATEMENTS, store
                )
                write_combined(rows, path if path.suffix == ".csv" else DEFAULT_CSV)
            st.cache_data.clear()
            st.sidebar.success(f"Combined {stats['final']} rows.")
            for w in warnings[:5]:
                st.sidebar.caption(w)
            st.rerun()
        except Exception as exc:  # noqa: BLE001
            st.sidebar.error(str(exc))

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
        default=cards,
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
        "path": path,
        "mtime": mtime,
        "row_count": row_count,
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


CUSTOM_CARD = "Custom…"


def _known_card_names(store=None, *extra: str) -> list[str]:
    """Built-in cards plus any already used in mappings / extras."""
    names: set[str] = set(KNOWN_CARDS)
    if store is not None:
        for m in store.mappings.values():
            if m.default_card:
                names.add(m.default_card)
            names.update(m.file_cards.values())
    for e in extra:
        if e and e.strip():
            names.add(e.strip())
    return sorted(names)


def _card_name_input(
    label: str,
    *,
    current: str | None,
    key: str,
    store=None,
    allow_none: bool = False,
    none_label: str = "(none — set per file or from filename)",
) -> str | None:
    """Select a card label, or type a new one via Custom…"""
    known = _known_card_names(store, current or "")
    opts: list[str] = []
    if allow_none:
        opts.append(none_label)
    opts.extend(known)
    if CUSTOM_CARD not in opts:
        opts.append(CUSTOM_CARD)

    current = (current or "").strip()
    if current and current not in known and current != none_label:
        # Ensure current custom value appears in the list
        opts = [o for o in opts if o != CUSTOM_CARD]
        opts.append(current)
        opts.append(CUSTOM_CARD)

    if allow_none and not current:
        idx = 0
    elif current in opts:
        idx = opts.index(current)
    else:
        idx = opts.index(CUSTOM_CARD) if CUSTOM_CARD in opts else 0

    choice = st.selectbox(label, options=opts, index=idx, key=key)
    if allow_none and choice == none_label:
        return None
    if choice == CUSTOM_CARD:
        typed = st.text_input(
            f"{label} (new name)",
            value=current if current and current not in known else "",
            key=f"{key}_custom",
            placeholder="e.g. Venmo, Chase Freedom, …",
        )
        typed = (typed or "").strip()
        return typed or None
    return choice


def page_import() -> None:
    st.header("Import & map")
    st.caption(
        "Create a named mapping (e.g. Amex), set columns once, then select every "
        "file that uses it. Repeat for other formats, then combine."
    )

    c1, c2 = st.columns(2)
    with c1:
        statements_dir = Path(
            st.text_input(
                "Statements folder",
                value=str(DEFAULT_STATEMENTS),
                key="statements_dir",
            )
        ).expanduser()
    with c2:
        combined_out = Path(
            st.text_input(
                "Combined output",
                value=str(DEFAULT_CSV),
                key="combined_out",
            )
        ).expanduser()

    if st.button("↻ Scan folder", use_container_width=False):
        st.cache_data.clear()
        st.rerun()

    st.caption(f"Saved in `{DEFAULT_MAPPINGS_PATH}`")

    store = ensure_seed_mappings(statements_dir, DEFAULT_MAPPINGS_PATH)
    files = list_statement_files(statements_dir)
    files_by_name = {f.name: f for f in files}
    if not files:
        st.warning(f"No CSV files in `{statements_dir}`.")
        return

    # --- Create mapping ---
    with st.expander("Create new mapping", expanded=not store.mappings):
        new_label = st.text_input("Mapping name", value="Amex", key="new_map_label")
        sample_opts = [f.name for f in files]
        new_sample = st.selectbox(
            "Sample file (for column names)",
            options=sample_opts,
            key="new_map_sample",
        )
        if st.button("Create mapping", type="primary", key="create_map_btn"):
            sample_info = files_by_name[new_sample]
            mdef = create_mapping(
                store,
                new_label,
                sample_headers=sample_info.headers,
                sample_file=new_sample,
            )
            # Pre-assign sample file
            card = infer_card_from_filename(sample_info.path) or mdef.default_card
            mdef.files = [new_sample]
            if card:
                mdef.default_card = card
            save_mappings(store)
            st.session_state.selected_mapping_id = mdef.id
            st.success(f"Created mapping “{mdef.label}”.")
            st.rerun()

    if not store.mappings:
        st.info("Create your first mapping above.")
        return

    # --- Select mapping ---
    map_ids = list(store.mappings.keys())
    if "selected_mapping_id" not in st.session_state:
        st.session_state.selected_mapping_id = map_ids[0]
    if st.session_state.selected_mapping_id not in store.mappings:
        st.session_state.selected_mapping_id = map_ids[0]

    labels = {
        mid: f"{m.label} ({len(m.files)} file{'s' if len(m.files) != 1 else ''})"
        for mid, m in store.mappings.items()
    }
    selected_id = st.radio(
        "Mappings",
        options=map_ids,
        format_func=lambda mid: labels[mid],
        index=map_ids.index(st.session_state.selected_mapping_id),
        key="mapping_radio",
    )
    st.session_state.selected_mapping_id = selected_id
    mdef = store.mappings[selected_id]

    st.subheader(f"Edit: {mdef.label}")

    mdef.label = st.text_input("Label", value=mdef.label, key=f"label_{selected_id}")

    mdef.default_card = _card_name_input(
        "Default card",
        current=mdef.default_card,
        key=f"dc_{selected_id}",
        store=store,
        allow_none=True,
    )

    # Sample file for column headers
    sample_choices = mdef.files or [f.name for f in files]
    if mdef.sample_file and mdef.sample_file in files_by_name:
        sample_default = mdef.sample_file
    elif mdef.files:
        sample_default = mdef.files[0]
    else:
        sample_default = files[0].name
    sample_name = st.selectbox(
        "Sample file (defines column dropdowns)",
        options=[f.name for f in files],
        index=[f.name for f in files].index(sample_default)
        if sample_default in files_by_name
        else 0,
        key=f"sample_{selected_id}",
    )
    mdef.sample_file = sample_name
    sample_info = files_by_name[sample_name]
    headers = sample_info.headers
    st.caption(
        "Sample headers: "
        + (" · ".join(headers) if headers else "(none)")
    )

    amount_mode = st.radio(
        "Amount mode",
        options=["single", "debit_credit"],
        format_func=lambda m: (
            "Single amount column" if m == "single" else "Debit + Credit columns"
        ),
        index=0 if mdef.amount_mode == "single" else 1,
        horizontal=True,
        key=f"mode_{selected_id}",
    )
    spend_only = st.checkbox(
        "Spend only (drop amount ≤ 0)",
        value=mdef.spend_only,
        key=f"spend_{selected_id}",
    )
    invert_amount = st.checkbox(
        "Invert amount sign (Venmo-style: money you send is negative in the file)",
        value=mdef.invert_amount
        or ("venmo" in (mdef.label or "").lower())
        or ("venmo" in (mdef.id or "").lower()),
        key=f"inv_{selected_id}",
        help=(
            "Venmo marks payments you send as - $X. Turn this on so those count as "
            "positive spend when Spend only is enabled."
        ),
    )

    st.markdown("**Column mapping**")
    col_l, col_r = st.columns(2)
    with col_l:
        transaction_date = _pick(
            "Transaction date *",
            headers,
            mdef.columns.get("transaction_date"),
            f"td_{selected_id}",
        )
        posted_date = _pick(
            "Posted date",
            headers,
            mdef.columns.get("posted_date"),
            f"pd_{selected_id}",
        )
        description = _pick(
            "Description / merchant *",
            headers,
            mdef.columns.get("description"),
            f"desc_{selected_id}",
        )
        category = _pick(
            "Category",
            headers,
            mdef.columns.get("category"),
            f"cat_{selected_id}",
        )
    with col_r:
        if amount_mode == "single":
            amount_col = _pick(
                "Amount *",
                headers,
                mdef.columns.get("amount"),
                f"amt_{selected_id}",
            )
            debit_col = credit_col = None
        else:
            amount_col = None
            debit_col = _pick(
                "Debit", headers, mdef.columns.get("debit"), f"deb_{selected_id}"
            )
            credit_col = _pick(
                "Credit", headers, mdef.columns.get("credit"), f"cred_{selected_id}"
            )
        card_last4 = _pick(
            "Card last 4",
            headers,
            mdef.columns.get("card_last4"),
            f"l4_{selected_id}",
        )

    columns = {
        "transaction_date": transaction_date,
        "posted_date": posted_date,
        "description": description,
        "amount": amount_col,
        "debit": debit_col,
        "credit": credit_col,
        "category": category,
        "card_last4": card_last4,
    }

    # --- Assign files ---
    st.markdown("**Files using this mapping**")
    file_to_map = store.file_to_mapping_id()
    assignable = []
    assign_help = {}
    for f in files:
        owner = file_to_map.get(f.name)
        if owner is None or owner == selected_id:
            assignable.append(f.name)
            assign_help[f.name] = f"{f.row_count} rows"
        else:
            other = store.mappings[owner].label
            assignable.append(f.name)
            assign_help[f.name] = f"{f.row_count} rows · currently “{other}”"

    selected_files = st.multiselect(
        "Select all files this mapping applies to",
        options=assignable,
        default=[f for f in mdef.files if f in assignable],
        format_func=lambda n: f"{n} ({assign_help.get(n, '')})",
        key=f"files_{selected_id}",
        help="Selecting a file assigned elsewhere will move it to this mapping when you save.",
    )

    # Header mismatch warnings
    mismatches = []
    for fname in selected_files:
        info = files_by_name[fname]
        if info.fingerprint != sample_info.fingerprint:
            mismatches.append(fname)
    if mismatches:
        st.warning(
            "These files have different headers than the sample "
            f"({sample_name}): " + ", ".join(mismatches)
        )

    # Per-file card overrides (supports Custom… for new card labels)
    st.markdown("**Card name per file**")
    st.caption(
        "Pick a known card or **Custom…** to type a new label "
        "(e.g. Venmo). This is what appears in charts."
    )
    file_cards: dict[str, str] = {}
    for fname in selected_files:
        inferred = infer_card_from_filename(Path(fname)) or ""
        current = mdef.file_cards.get(fname) or mdef.default_card or inferred or ""
        card = _card_name_input(
            fname,
            current=current,
            key=f"fc_{selected_id}_{fname}",
            store=store,
            allow_none=False,
        )
        if not card:
            card = inferred or mdef.default_card or "Unknown"
        # Store override unless it matches default_card
        if mdef.default_card and card == mdef.default_card:
            pass
        else:
            file_cards[fname] = card

    # Preview
    draft = MappingDef(
        id=mdef.id,
        label=mdef.label,
        amount_mode=amount_mode,
        columns=columns,
        spend_only=spend_only,
        default_card=mdef.default_card,
        files=selected_files,
        file_cards=file_cards,
        sample_file=sample_name,
        invert_amount=invert_amount,
    )
    complete = mapping_def_is_complete(draft)
    if complete:
        st.success("Required columns mapped.")
    else:
        st.warning("Map transaction date, description, and amount (or debit/credit).")

    if complete and sample_info.row_count > 0:
        fm = file_mapping_from_def(draft, sample_name)
        try:
            preview_rows, pstats = parse_file_with_mapping(
                sample_info.path, fm, limit=8
            )
            st.markdown(f"**Preview** from `{sample_name}`")
            st.dataframe(
                [
                    {
                        "date": r.transaction_date,
                        "description": r.description[:60],
                        "amount": r.amount,
                        "category": (r.category or "")[:40],
                        "card": r.card,
                    }
                    for r in preview_rows
                ],
                use_container_width=True,
                hide_index=True,
            )
            st.caption(
                f"Parsed {pstats['parsed']} · skipped {pstats['skipped']} · "
                f"spend-filtered {pstats['spend_filtered']}"
            )
        except Exception as exc:  # noqa: BLE001
            st.error(f"Preview failed: {exc}")

    b1, b2, b3 = st.columns(3)
    with b1:
        if st.button("Suggest columns from sample", key=f"sug_{selected_id}"):
            mode, cols = suggest_columns(headers)
            mdef.amount_mode = mode
            mdef.columns = cols
            save_mappings(store)
            st.rerun()
    with b2:
        if st.button("Save mapping", type="primary", key=f"save_{selected_id}"):
            mdef.label = draft.label
            mdef.amount_mode = amount_mode
            mdef.columns = columns
            mdef.spend_only = spend_only
            mdef.invert_amount = invert_amount
            mdef.default_card = draft.default_card
            mdef.sample_file = sample_name
            store.assign_files(selected_id, selected_files, file_cards=file_cards)
            # assign_files may clear file_cards for default; re-apply overrides
            mdef.file_cards = {
                f: file_cards[f]
                for f in selected_files
                if f in file_cards
                and (
                    not mdef.default_card
                    or file_cards[f] != mdef.default_card
                )
            }
            # If no default, store all file_cards
            if not mdef.default_card:
                mdef.file_cards = {
                    f: file_cards.get(f)
                    or infer_card_from_filename(Path(f))
                    or "Unknown"
                    for f in selected_files
                }
            save_mappings(store)
            st.success(f"Saved “{mdef.label}” with {len(selected_files)} file(s).")
            st.rerun()
    with b3:
        if st.button("Delete mapping", key=f"del_{selected_id}"):
            del store.mappings[selected_id]
            save_mappings(store)
            st.session_state.pop("selected_mapping_id", None)
            st.rerun()

    # --- Coverage + combine ---
    st.divider()
    store = load_mappings()
    cov = coverage_summary(store, files)
    st.subheader("Coverage")
    st.write(
        f"**{cov['assigned']}** / **{cov['total_with_rows']}** files with data assigned"
    )
    if cov["unassigned"]:
        st.warning("Unassigned: " + ", ".join(cov["unassigned"]))
    if cov["empty"]:
        st.caption("Empty files (ignored): " + ", ".join(cov["empty"]))

    incomplete = [
        m.label
        for m in store.mappings.values()
        if m.files and not mapping_def_is_complete(m)
    ]
    if incomplete:
        st.warning("Incomplete mappings: " + ", ".join(incomplete))

    dedupe = st.checkbox("De-duplicate overlapping statements", value=True)
    can_combine = (
        cov["assigned"] > 0
        and not cov["unassigned"]
        and not incomplete
    )
    if cov["unassigned"]:
        st.caption("Combine stays enabled only when every non-empty file is assigned.")
        # Allow combine with unassigned skipped:
        can_combine_partial = cov["assigned"] > 0 and not incomplete
    else:
        can_combine_partial = can_combine

    if st.button(
        "Combine assigned files",
        type="primary",
        disabled=not can_combine_partial,
        use_container_width=True,
    ):
        try:
            with st.spinner("Combining…"):
                rows, per_file, stats, warnings = combine_with_mappings(
                    statements_dir, store, dedupe=dedupe
                )
                write_combined(rows, combined_out)
            st.cache_data.clear()
            st.success(
                f"Wrote {stats['final']} transactions to `{combined_out}` "
                f"(parsed {stats['raw_parsed']}, "
                f"filtered {stats['spend_filtered']}, "
                f"deduped {stats['duplicates_removed']})."
            )
            st.dataframe(
                [{"file": k, "rows_kept": v} for k, v in per_file.items()],
                use_container_width=True,
                hide_index=True,
            )
            for w in warnings:
                st.caption(f"Note: {w}")
            st.info("Open **By card** or **By category** to chart.")
        except Exception as exc:  # noqa: BLE001
            st.error(str(exc))


def tab_by_card(filters: dict) -> None:
    path: Path = filters["path"]
    if not path.is_file():
        st.info("No combined CSV yet. Use **Import & map** to combine statements.")
        return

    c1, c2, c3 = st.columns([1, 2, 1])
    with c1:
        window = st.number_input("MA window (months)", min_value=1, value=3, step=1)
    with c2:
        title = st.text_input("Chart title (optional)", value="", key="card_title")
    with c3:
        save_path = st.text_input(
            "Save path", value=str(SPEND_PNG), key="card_save_path"
        )

    venmo_paybacks = st.toggle(
        "Venmo paybacks as negative card",
        value=False,
        key="venmo_paybacks_toggle",
        help=(
            "When on, money people sent you on Venmo (after invert-on-import) shows as "
            "“Venmo paybacks” with negative $ and lowers the monthly average. "
            "Requires Venmo mapping: Invert amount ON, Spend only OFF, then re-combine."
        ),
    )
    if venmo_paybacks:
        st.caption(
            "Paybacks reduce net spend for the month (dotted average uses net). "
            "Re-combine Venmo with **Invert amount** and **Spend only** unchecked "
            "so received money is stored as negative amounts."
        )

    card_set = set(filters["selected_cards"]) if filters["selected_cards"] else None
    date_range: DateRange = filters["date_range"]

    try:
        months, card_names, data = load_monthly_by_card(
            path,
            cards=card_set,
            date_range=date_range,
            venmo_paybacks=venmo_paybacks,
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
        if venmo_paybacks and chart_title:
            chart_title = f"{chart_title} · paybacks netted"
        elif venmo_paybacks:
            chart_title = "Monthly spending · paybacks netted"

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
        payback_total = sum(
            data[m].get("Venmo paybacks", 0.0) for m in months
        )

        m1, m2, m3, m4 = st.columns(4)
        m1.metric("Net total", f"${total:,.0f}")
        m2.metric("Monthly avg (net)", f"${avg:,.0f}")
        m3.metric("Months", str(len(months)))
        if venmo_paybacks:
            m4.metric("Venmo paybacks", f"${payback_total:,.0f}")
        else:
            m4.metric("Cards", str(len(card_names)))

        b1, b2 = st.columns(2)
        with b1:
            if png and st.button("Save PNG", key="save_card_png"):
                out = Path(save_path).expanduser()
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(png)
                st.success(f"Saved {out}")
            elif not png:
                st.caption("Use the camera icon on the chart to download an image.")
        with b2:
            if png:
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
        st.info("No combined CSV yet. Use **Import & map** to combine statements.")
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

        b1, b2 = st.columns(2)
        with b1:
            if png and st.button("Save PNG", key="save_cat_png"):
                out = Path(save_path).expanduser()
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(png)
                st.success(f"Saved {out}")
            elif not png:
                st.caption("Use the camera icon on the chart to download an image.")
        with b2:
            if png:
                st.download_button(
                    "Download PNG",
                    data=png,
                    file_name="spending_by_category.png",
                    mime="image/png",
                    key="dl_cat_png",
                )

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


def tab_category_averages(filters: dict) -> None:
    """Average monthly spend by category (period total ÷ months)."""
    path: Path = filters["path"]
    if not path.is_file():
        st.info("No combined CSV yet. Use **Import & map** to combine statements.")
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
    save_path = st.text_input(
        "Save path",
        value=str(ROOT / "data" / "category_averages.png"),
        key="avg_save_path",
    )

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

        b1, b2 = st.columns(2)
        with b1:
            if png and st.button("Save PNG", key="save_avg_png"):
                out = Path(save_path).expanduser()
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(png)
                st.success(f"Saved {out}")
            elif not png:
                st.caption("Use the camera icon on the chart to download an image.")
        with b2:
            if png:
                st.download_button(
                    "Download PNG",
                    data=png,
                    file_name="category_averages.png",
                    mime="image/png",
                    key="dl_avg_png",
                )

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


def main() -> None:
    st.set_page_config(
        page_title="Budget App",
        page_icon="💳",
        layout="wide",
        initial_sidebar_state="expanded",
    )

    page = sidebar_nav()

    if page == "Import & map":
        page_import()
        return

    filters = chart_filters()
    path = filters["path"]
    if path.is_file() and filters["row_count"]:
        st.caption(
            f"**{path}** · {filters['row_count']:,} transactions · "
            f"cards: {', '.join(filters['cards']) or '—'}"
        )

    if page == "By card":
        st.header("Spending by card")
        tab_by_card(filters)
    elif page == "By category":
        st.header("Spending by category")
        tab_by_category(filters)
    else:
        st.header("Category averages (per month)")
        tab_category_averages(filters)



if __name__ == "__main__":
    main()
