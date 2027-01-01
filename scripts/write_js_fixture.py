"""Write the parity fixture the Node tests check against the Python app."""

from __future__ import annotations

import json
import sys
from dataclasses import asdict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from combine_statements import (  # noqa: E402
    dedupe_transactions,
    format_amount,
    parse_date,
    parse_money,
)
from date_ranges import resolve_date_range, resolve_preset  # noqa: E402
from bank_accounts import (  # noqa: E402
    bank_account_name,
    detect_account_kind,
    direction_from_type,
    mask_account_number,
    mask_csv_account_numbers,
)
from import_mapping import (  # noqa: E402
    FileMapping,
    account_name_from_filename,
    import_statement_files,
    mapping_is_complete,
    read_statement_dicts,
    suggest_columns,
)
from bank_accounts import is_bank_row  # noqa: E402
from flow import (  # noqa: E402
    INCOME,
    TRANSFER,
    _tx_key,
    build_flow_model,
    flow_from_row,
    issuer_hints,
    looks_like_card_payment,
    match_account_transfers,
    match_card_payments,
)
from investing import investment_name, looks_like_investment  # noqa: E402
from merchant_rules import load_rules, match_merchant_rule, normalize_description  # noqa: E402
from repeating import (  # noqa: E402
    day_matches,
    day_offset,
    detect_series,
    is_worth_showing,
    merchant_key,
    merchant_name,
    list_series,
    repayment_suggestions,
    rule_label,
    series_line,
    series_rule_for,
    series_when,
)
from plot_categories import (  # noqa: E402
    CORE_CATEGORIES,
    aggregate,
    build_rule_report,
    categories_rolled_into_other,
    drop_edge_partial_months as drop_edge_cats,
    load_transactions,
    normalize_category,
)
from plot_spending import (  # noqa: E402
    drop_edge_partial_months as drop_edge_cards,
    load_monthly_by_card,
    monthly_totals,
    moving_average,
)

OUT = ROOT / "web" / "test" / "fixtures" / "parity.json"
SAMPLE = ROOT / "web" / "sample"
TODAY = date(2026, 12, 24)

DATE_CASES = [
    "2024-04-01",
    "2024-04-01T14:39:46",
    "2024-04-01T14:39:46Z",
    "04/01/2024",
    "04/01/24",
    "04-01-2024",
    "01/04/2024",
    "13/04/2024",
    "2024-04-01 14:39:46",
    "",
    "  2024-04-01  ",
]
MONEY_CASES = [
    "12.34",
    "$12.34",
    "- $520.00",
    "+ $50.00",
    "(12.34)",
    "1,234.56",
    "",
    "abc",
    "\u221212.00",
    "\u20135",
]
RULE_CASES = [
    "COSTCO GAS #123",
    "COSTCO WHSE",
    "SHELL OIL 123",
    "  chipotle  2210 ",
    "UNKNOWN MERCHANT",
    "AMZN.COM BILL",
]
HEADER_CASES = [
    ["Transaction Date", "Posted Date", "Card No.", "Description", "Category", "Debit", "Credit"],
    ["Trans. Date", "Post Date", "Description", "Amount", "Category"],
    ["Date", "Description", "Amount", "Category"],
    ["Posted Date", "Payee", "Withdrawal", "Deposit", "Memo"],
]

# Bank layouts the app must read: the owner's own export, a deposit/withdrawal
# pair, a debit/credit pair, and one signed amount with a balance.
BANK_HEADER_CASES = [
    [
        "Account Number",
        "Transaction Description",
        "Transaction Date",
        "Transaction Type",
        "Transaction Amount",
        "Balance",
    ],
    ["Date", "Description", "Deposit", "Withdrawal", "Balance"],
    ["Transaction Date", "Description", "Debit", "Credit", "Balance"],
    ["Date", "Description", "Amount", "Balance"],
]

BANK_ROWS = [
    ("2026-01-01", "ACME CORP DIRECT DEP", "Credit", "2875.44"),
    ("2026-01-02", "VENMO PAYMENT TO R ELLISON", "Debit", "1850.00"),
    ("2026-01-08", "CAPITAL ONE CARD PAYMENT", "Debit", "616.55"),
    ("2026-01-28", "INTEREST PAYMENT", "Credit", "1.85"),
]


def _sample_files() -> list[tuple[str, bytes]]:
    files = []
    for path in sorted(SAMPLE.glob("*.csv")):
        files.append((path.name, path.read_bytes()))
    if not files:
        raise FileNotFoundError(f"No sample CSVs in {SAMPLE}")
    return files


def _tx_dicts(result) -> list[dict]:
    """Rows as JSON, with a card row's empty bank fields left out.

    A card row has no running balance and no direction of its own, so the
    Python dataclass carries them as empty strings while the JavaScript row
    simply does not have them. Dropping the empties here is what makes the two
    comparable without either side pretending a card has a balance.
    """
    rows = []
    for tx in result.transactions:
        row = asdict(tx)
        if not row.get("account_kind"):
            for key in ("account_kind", "direction", "balance"):
                row.pop(key, None)
        rows.append(row)
    return rows


def build_fixture() -> dict:
    dates = []
    for value in DATE_CASES:
        try:
            dates.append({"input": value, "output": parse_date(value), "error": None})
        except ValueError as exc:
            dates.append({"input": value, "output": None, "error": str(exc)})

    money = [{"input": value, "output": parse_money(value)} for value in MONEY_CASES]
    amounts = [format_amount(v) for v in (0.0, -0.0, 1.2, -1.2, 1.225, 1.235)]

    rules = load_rules()
    rule_hits = [
        {
            "description": text,
            "normalized": normalize_description(text),
            "category": match_merchant_rule(text, rules=rules),
        }
        for text in RULE_CASES
    ]

    presets = {}
    for name in ("all", "last_month", "last_3_months", "ytd", "last_year"):
        rng = resolve_preset(name, today=TODAY)
        presets[name] = {
            "start": rng.start.isoformat() if rng.start else None,
            "end": rng.end.isoformat() if rng.end else None,
            "label": rng.label,
        }
    custom = resolve_date_range(start="2026-03-01", end="2026-03", today=TODAY)

    suggestions = []
    for headers in HEADER_CASES:
        mode, cols = suggest_columns(headers)
        suggestions.append({"headers": headers, "amount_mode": mode, "columns": cols})

    bank_suggestions = []
    bank_kinds = []
    for headers in BANK_HEADER_CASES:
        mode, cols = suggest_columns(headers)
        bank_suggestions.append({"headers": headers, "amount_mode": mode, "columns": cols})
        kind, reason = detect_account_kind(headers=headers, rows=None)
        bank_kinds.append({"headers": headers, "kind": kind, "reason": reason})

    bank_text = (
        "Account Number,Transaction Description,Transaction Date,Transaction Type,"
        "Transaction Amount,Balance\n"
        + "\n".join(
            f"62913756,{description},{day},{kind},{amount},{balance}"
            for (day, description, kind, amount), balance in zip(
                BANK_ROWS, ("6287.99", "4437.99", "3821.44", "3823.29")
            )
        )
        + "\n"
    )
    bank_imported = import_statement_files(
        [("Checking.csv", bank_text.encode("utf-8"))]
    )

    filenames = [
        "2024 08-12 Journey.csv",
        "2026-08-18_transaction_download.csv",
        "Discover-Last12Months-20260818.csv",
        "quicksilver.csv",
        "2026 Amex.csv",
    ]

    sample_files = _sample_files()
    imported = import_statement_files(sample_files)
    rows = _tx_dicts(imported)

    # Manual override path: remap Discover description column to itself.
    discover_text = (SAMPLE / "2026 Discover.csv").read_text(encoding="utf-8")
    headers, _dicts = read_statement_dicts(discover_text)
    mode, cols = suggest_columns(headers)
    override = FileMapping(
        card="Discover",
        amount_mode=mode,
        columns=cols,
        spend_only=True,
        invert_amount=False,
    )
    overridden = import_statement_files(
        [("2026 Discover.csv", (SAMPLE / "2026 Discover.csv").read_bytes())],
        overrides={"2026 Discover.csv": override},
    )

    # The aggregation fixture is the card statements only. A bank account's rows
    # are imported and listed but kept out of every spending total until bank
    # spending arrives, so they are not part of what the charts compute.
    # Every row, card and bank: bank spending counts now, and a card payment is
    # a transfer on both sides, so the flows decide what is in the totals.
    flows = build_flow_model(rows)
    loaded = load_transactions(
        rows=rows,
        normalize=True,
        use_merchant_rules=True,
        drop_venmo_paybacks=False,
        flows=flows,
    )
    loaded_rule_hits = getattr(load_transactions, "last_rule_hits", 0)
    trimmed = drop_edge_cats(loaded)
    categories, totals, months, monthly = aggregate(trimmed, always=CORE_CATEGORIES)
    named, remainder, other_detail = categories_rolled_into_other(
        categories, totals, 8, always=CORE_CATEGORIES
    )

    ytd = resolve_preset("ytd", today=TODAY)
    ytd_rows = load_transactions(
        rows=rows,
        normalize=True,
        use_merchant_rules=True,
        date_range=ytd,
        drop_venmo_paybacks=False,
        flows=flows,
    )

    card_months, card_names, card_data = load_monthly_by_card(
        rows=rows, drop_venmo_paybacks=False, flows=flows
    )
    trimmed_months, trimmed_data = drop_edge_cards(
        card_months, card_data, rows=rows
    )
    totals_by_month = monthly_totals(trimmed_months, card_names, trimmed_data)
    ma = moving_average(totals_by_month, 3)

    report = build_rule_report(rows=rows, drop_venmo_paybacks=False, flows=flows)

    # Tiny combine/dedupe case
    dup_rows = imported.transactions[:3] + imported.transactions[:1]
    deduped = dedupe_transactions(dup_rows)

    unread_csv = b"Hello,World\n1,2\n"
    unread = import_statement_files([("notes.csv", unread_csv)])

    # The flow model: what each row is, and which rows are two halves of one
    # transfer. The counts and the per-description reading are what the two
    # implementations have to agree on.
    flow_counts = {}
    for flow in flows.flows.values():
        flow_counts[flow["kind"]] = flow_counts.get(flow["kind"], 0) + 1
    flow_cases = [
        {
            "description": description,
            "account_kind": account_kind,
            "amount": amount,
            "kind": flow_from_row(
                {"description": description, "account_kind": account_kind, "amount": amount, "direction": ""}
            )[0],
        }
        for description, account_kind, amount in (
            ("CAPITAL ONE CARD PAYMENT", "bank", "612.40"),
            ("DISCOVER PAYMENT", "bank", "318.75"),
            ("AMEX EPAYMENT", "bank", "742.10"),
            ("AUTOPAY", "bank", "400.00"),
            ("TRANSFER TO SAVINGS", "bank", "400.00"),
            ("TRANSFER FROM CHECKING", "bank", "-400.00"),
            ("ACME CORP DIRECT DEP", "bank", "-2875.44"),
            ("INTEREST PAYMENT", "bank", "-1.85"),
            ("VENMO PAYMENT TO R ELLISON", "bank", "1850.00"),
            ("CITY WATER UTILITY", "bank", "46.80"),
            ("VENMO PAYMENT TO MARCUS L", "bank", "65.00"),
            ("CHECK #1042", "bank", "250.00"),
            # Money moved into a brokerage, and the two shapes that only look
            # like it: an insurer at a firm that also sells insurance, and a
            # withdrawal coming back.
            ("ROBINHOOD SECURITIES", "bank", "250.00"),
            ("FIDELITY INVESTMENTS", "bank", "300.00"),
            ("ROTH IRA CONTRIBUTION", "bank", "150.00"),
            ("FIDELITY INSURANCE PREMIUM", "bank", "180.00"),
            ("FIDELITY BROKERAGE FEE", "bank", "4.95"),
            ("ROBINHOOD SECURITIES", "bank", "-250.00"),
            ("AMAZON RETURN", "", "-42.00"),
            ("PAYMENT RECEIVED", "", "-500.00"),
            ("WHOLEFDS MKT 102", "", "58.40"),
        )
    ]

    # The detection itself, so the two implementations agree on the words and
    # not only on the sample's rows.
    investment_cases = [
        {
            "description": description,
            "direction": "",
            "investing": looks_like_investment(description),
            "name": investment_name(description),
        }
        for description in (
            "ROBINHOOD SECURITIES",
            "FIDELITY INVESTMENTS",
            "VANGUARD BUY",
            "CHARLES SCHWAB BROKERAGE",
            "WEBULL",
            "M1 FINANCE",
            "MERRILL LYNCH",
            "ROTH IRA CONTRIBUTION",
            "401K CONTRIBUTION",
            "BROKERAGE TRANSFER",
            "FIDELITY INSURANCE PREMIUM",
            "FIDELITY TITLE COMPANY",
            "THE STASH HOTEL",
            "MERRILL STREET CAFE",
            "ROBINHOOD WITHDRAWAL",
            "FIDELITY BROKERAGE FEE",
            "VENMO PAYMENT TO R ELLISON",
            "CITY WATER UTILITY",
            # The wording a Capital One 360 export uses for money leaving
            # checking, and the firms the owner named.
            "Withdrawal to ROBINHOOD",
            "ROBINHOOD DEBITS",
            "Robinhood Funding",
            "Withdrawal to Fidelity",
            "SCHWAB BROKERAGE MONEYLINK",
            "IBKR",
            "CRYPTO.COM",
            "Debit Card Purchase - Cash App Cash App Ca",
        )
    ]
    # The same detection with the direction the bank's Type column supplies,
    # which is what decides a "Withdrawal to ROBINHOOD" contribution.
    investment_direction_cases = [
        {
            "description": description,
            "direction": direction,
            "investing": looks_like_investment(description, direction=direction),
        }
        for description, direction in (
            ("Withdrawal to ROBINHOOD", "out"),
            ("Withdrawal to Fidelity", "out"),
            ("Withdrawal to ROBINHOOD", "in"),
            ("ROBINHOOD SECURITIES", "in"),
            ("FIDELITY", "out"),
            ("FIDELITY", ""),
            ("INVESTMENT ACCOUNT", "out"),
            ("INVESTMENT ACCOUNT", ""),
            ("ROBINHOOD SELL", "out"),
            ("ROBINHOOD WITHDRAWAL", "out"),
            ("ROBINHOOD WITHDRAWAL", ""),
            ("VANGUARD SELL", "out"),
            ("FIDELITY BROKERAGE FEE", "out"),
            ("Debit Card Purchase - Cash App Cash App Ca", "out"),
        )
    ]

    # The cash flow the web app draws, so the two implementations are pinned to
    # the same totals. Both read the same flows, and both leave Investing out of
    # the spending by default.
    from cash_flow import build_cash_flow_model
    from plot_categories import display_category_for

    default_off = {"One-offs", "Investing"}
    cash = build_cash_flow_model(
        rows=rows,
        flows=flows,
        category_for=display_category_for,
        is_off=lambda category: category in default_off,
    )
    cash_as_spent = build_cash_flow_model(
        rows=rows,
        flows=flows,
        category_for=display_category_for,
        is_off=lambda category: category in default_off,
        investing_in_spending=True,
    )

    # Repeating payments: the same detection both apps run, so the two agree on
    # what a series is and on how it is worded. A rule saved for one series is
    # fed back in, because applying it to the rows is the half that has to agree
    # as well.
    series = detect_series(rows, flow_for=lambda row: flows.flows.get(_tx_key(row)))
    series_fixture = [
        {
            "payee_key": entry["payee_key"],
            "payee": entry["payee"],
            "counterparty": entry.get("counterparty", ""),
            "direction": entry.get("direction", "out"),
            "cadence": entry["cadence"],
            "amount": round(entry["amount"], 2),
            "amount_low": round(entry["amount_low"], 2),
            "amount_high": round(entry["amount_high"], 2),
            "day": entry["day"],
            "window": entry["window"],
            "count": entry["count"],
            "months": entry["months"],
            "first": entry["first"],
            "last": entry["last"],
            "line": series_when(entry),
            "series_line": series_line(entry),
            "shown": is_worth_showing(entry),
        }
        for entry in series
    ]
    # One rule, the Cash App rent, applied to the sample. Every rent charge
    # should pick it up and no other Cash App row should.
    rent = next(entry for entry in series if entry["payee_key"] == "CASH APP")
    rent_rule = {
        rent["id"]: {
            "payee": rent["payee_key"],
            "direction": rent.get("direction", "out"),
            "cadence": rent["cadence"],
            "amountCents": round(rent["amount"] * 100),
            "lowCents": round(rent["amount_low"] * 100),
            "highCents": round(rent["amount_high"] * 100),
            "day": rent["day"],
            "window": rent["window"],
            "category": "Rent",
        }
    }
    rent_matches = [
        {
            "date": row["transaction_date"],
            "description": row["description"],
            "amount": row["amount"],
            "covered": series_rule_for({"series": rent_rule}, row) is not None,
        }
        for row in rows
        if merchant_key(row["description"]) == "CASH APP"
    ]

    # The repayment the owner asked for: the roommate's half, filed against the
    # rent. Every one of those charges should pick the rule up, no other Venmo
    # send should, and the series list should say what the money is.
    half = next(entry for entry in series if entry.get("direction") == "in" and entry["amount"] == 925)
    repayment_rule = {
        half["id"]: {
            "payee": half["payee_key"],
            "direction": "in",
            "cadence": half["cadence"],
            "amountCents": round(half["amount"] * 100),
            "lowCents": round(half["amount_low"] * 100),
            "highCents": round(half["amount_high"] * 100),
            "day": half["day"],
            "window": half["window"],
            "category": "",
            "flow": "repayment",
            "repaymentFor": "Rent",
        }
    }
    repayment_matches = [
        {
            "date": row["transaction_date"],
            "description": row["description"],
            "amount": row["amount"],
            "covered": series_rule_for({"series": repayment_rule}, row) is not None,
        }
        for row in rows
        if merchant_key(row["description"]) == "VENMO"
    ]
    repayment_hints = [
        {
            "series": entry["series"]["id"],
            "bill": entry["bill"]["payee_key"],
            "bill_amount": round(entry["bill"]["amount"], 2),
            "share": entry["share"],
            "days": entry["days"],
        }
        for entry in repayment_suggestions(series)
    ]

    return {
        "today": TODAY.isoformat(),
        "repeating": {
            "series": series_fixture,
            "shown": [entry["line"] for entry in series_fixture if entry["shown"]],
            "listed": [series_line(entry) for entry in list_series(series)],
            "suggestions": repayment_hints,
            "repayment_rule": {
                "id": half["id"],
                "repaymentFor": "Rent",
                "label": rule_label(
                    {
                        "payee": half["payee_key"],
                        "direction": "in",
                        "counterparty": half.get("counterparty", ""),
                        "cadence": half["cadence"],
                        "amountCents": round(half["amount"] * 100),
                        "day": half["day"],
                        "flow": "repayment",
                        "repaymentFor": "Rent",
                    }
                ),
            },
            "repayment_matches": repayment_matches,
            "payee_keys": [
                {"description": description, "key": merchant_key(description), "name": merchant_name(description)}
                for description in (
                    "VENMO PAYMENT TO MARCUS L",
                    "VENMO PAYMENT TO R ELLISON",
                    "Venmo *Sam Patel",
                    "ZELLE TO LANDLORD",
                    "CASH APP*COFFEE",
                    "CHECK #1042",
                    "WHOLEFDS MKT #102",
                    "AMZN Mktp US*2H4KL9",
                    "SHELL OIL 12991",
                )
            ],
            # The day window, including the month-end clamp: a payment due on the
            # 31st posts on the 28th in February and still counts.
            "day_window": [
                {"date": date, "day": day, "matches": day_matches(date, day), "offset": day_offset(date, day)}
                for date, day in (
                    ("2026-01-02", 2),
                    ("2026-01-05", 2),
                    ("2026-01-06", 2),
                    ("2026-02-28", 31),
                    ("2026-02-27", 31),
                    ("2026-02-24", 31),
                    ("2026-04-30", 31),
                    ("2026-09-01", 31),
                    ("2026-12-01", 1),
                )
            ],
            "rent_rule": {"id": rent["id"], "category": "Rent"},
            "rent_matches": rent_matches,
        },
        "cash_flow": {
            "total_in": cash["total_in"],
            "total_out": cash["total_out"],
            "total_invested": cash["total_invested"],
            "net": cash["net"],
            "savings_rate": cash["savings_rate"],
            "months": cash["months"],
            "as_spent_total_out": cash_as_spent["total_out"],
            "as_spent_net": cash_as_spent["net"],
        },
        "flow": {
            "counts": flow_counts,
            "pairs": len(flows.pairs),
            "card_pairs": len([pair for pair in flows.pairs if "bank" in pair]),
            "matched": flows.counts["matched"],
            "unmatched": flows.counts["unmatched"],
            "cases": flow_cases,
            "issuer_hints": {
                description: issuer_hints(description)
                for description in (
                    "CAPITAL ONE CARD PAYMENT",
                    "AMEX EPAYMENT",
                    "DISCOVER PAYMENT",
                    "VENMO PAYMENT TO MARCUS L",
                )
            },
            "card_payment_readings": {
                description: looks_like_card_payment(description)
                for description in (
                    "CAPITAL ONE CARD PAYMENT",
                    "AMEX EPAYMENT",
                    "DISCOVER PAYMENT",
                    "VENMO PAYMENT TO R ELLISON",
                    "VENMO PAYMENT TO MARCUS L",
                    "INTEREST PAYMENT",
                    "ONLINE BANKING TRANSFER TO CHECKING",
                    "WATER BILL PAYMENT",
                )
            },
            "investment_cases": investment_cases,
            "investment_direction_cases": investment_direction_cases,
        },
        "parse_date": dates,
        "parse_money": money,
        "format_amount": amounts,
        "merchant_rules": rule_hits,
        "normalize_category": [
            {"input": raw, "output": normalize_category(raw)}
            for raw in ("Dining", "Gas/Automotive", "Supermarkets", "", "Custom Label")
        ],
        "presets": presets,
        "custom_range": {
            "start": custom.start.isoformat() if custom.start else None,
            "end": custom.end.isoformat() if custom.end else None,
            "label": custom.label,
        },
        "suggest_columns": suggestions,
        "bank_suggest_columns": bank_suggestions,
        "bank_account_kinds": bank_kinds,
        "bank_masking": {
            "full": "62913756",
            "masked": mask_account_number("62913756"),
            "csv": mask_csv_account_numbers(bank_text),
            "csv_is_stable": mask_csv_account_numbers(mask_csv_account_numbers(bank_text))
            == mask_csv_account_numbers(bank_text),
        },
        "bank_import": {
            "stats": bank_imported.stats,
            "reports": [
                {
                    "name": report.name,
                    "status": report.status,
                    "accounts": report.accounts,
                    "rows_kept": report.rows_kept,
                    "columns_used": report.columns_used,
                    "account_kind": report.account_kind,
                    "account_last4": report.account_last4,
                }
                for report in bank_imported.reports
            ],
            "transactions": _tx_dicts(bank_imported),
        },
        "bank_helpers": {
            "direction_from_type": {
                value: direction_from_type(value)
                for value in ("Debit", "Credit", "Withdrawal", "Deposit", "Sale", "Transfer", "")
            },
            "bank_account_name": bank_account_name("Checking", "3756"),
            "bank_account_name_no_digits": bank_account_name("Savings", ""),
        },
        "account_names": [
            {"filename": name, "account": account_name_from_filename(name)}
            for name in filenames
        ],
        "import": {
            "stats": imported.stats,
            "reports": [
                {
                    "name": report.name,
                    "status": report.status,
                    "accounts": report.accounts,
                    "rows_kept": report.rows_kept,
                    "columns_used": report.columns_used,
                }
                for report in imported.reports
            ],
            "transactions": rows,
        },
        "override_import": {
            "complete": mapping_is_complete(override),
            "stats": overridden.stats,
            "final": overridden.stats["final"],
        },
        "categories": {
            "rule_hits": loaded_rule_hits,
            "loaded_count": len(loaded),
            "trimmed_count": len(trimmed),
            "categories": categories,
            "totals": totals,
            "months": months,
            "monthly": monthly,
            "named": named,
            "remainder": remainder,
            "other_detail": other_detail,
        },
        "ytd": {
            "count": len(ytd_rows),
            "first": ytd_rows[0]["date"] if ytd_rows else None,
            "last": ytd_rows[-1]["date"] if ytd_rows else None,
        },
        "cards": {
            "months": trimmed_months,
            "card_names": card_names,
            "data": trimmed_data,
            "totals": totals_by_month,
            "moving_average": ma,
        },
        "rule_report": {
            "rule_hits": report["rule_hits"],
            "transitions": report["transitions"][:10],
            "bank_totals": report["bank_totals"],
            "refined_totals": report["refined_totals"],
        },
        "dedupe": {
            "input": len(dup_rows),
            "output": len(deduped),
        },
        "unrecognized": {
            "status": unread.reports[0].status,
            "headers": unread.reports[0].headers,
        },
    }


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(build_fixture(), indent=2) + "\n")
    print(OUT)


if __name__ == "__main__":
    main()
