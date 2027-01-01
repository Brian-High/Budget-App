"""What the visitor decided about their own spending.

Mirrors ``web/js/decisions.js``. Statements are read-only: every re-upload parses
to the same rows. A decision is a separate, small record of disagreements — this
charge is not really groceries, that payment is not spending — applied on top of
whatever the statements say. Keeping them apart means a new upload cannot undo a
decision, and forgetting the statements does not throw the decisions away.

Five kinds, each with its own identity:

    tx        one charge, by its stable transaction id
    series    one repeating payment: payee, amount range and day window
    merchant  every charge whose merchant name normalizes to the same key
    category  a display rename ("Merchandise" reads "Household")
    note      free text on one charge

The order they are listed in is the order they win in: a charge's own decision,
then the repeating payment it belongs to, then its merchant. A one-off edit is
never overwritten by a rule the visitor saved for a series.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from repeating import (
    CADENCES,
    DAY_WINDOW,
    merchant_key,
    merchant_name,
    series_rule_for,
)

DECISION_VERSION = 3

#: What a decision can say about a charge.
NOT_SPENDING = "not-spending"

#: The flows a visitor can put a charge into by hand.
DECIDABLE_FLOWS = ("spending", "income", "refund", "transfer", "investing", "repayment")

#: The two views the app opens in.
DECIDABLE_VIEWS = ("spending", "cashflow")

#: Kept short so the JSON a visitor downloads stays readable.
DECISION_KINDS = ("tx", "series", "merchant", "category", "note")

__all__ = [
    "DECIDABLE_FLOWS",
    "DECIDABLE_VIEWS",
    "DECISION_KINDS",
    "DECISION_VERSION",
    "NOT_SPENDING",
    "add_category",
    "count_decisions",
    "decision_for",
    "empty_decisions",
    "export_decisions",
    "has_decisions",
    "import_decisions",
    "list_decisions",
    "merchant_key",
    "merchant_name",
    "normalize_decisions",
    "remove_decision",
    "rename_category",
    "set_category_rename",
    "set_merchant_decision",
    "set_series_decision",
    "set_transaction_decision",
]


def _text(value: Any, max_length: int = 120) -> str:
    return str(value if value is not None else "").strip()[:max_length]


def _cents(value: Any) -> int:
    try:
        return round(float(value))
    except (TypeError, ValueError):
        return 0


def empty_decisions() -> dict:
    """A fresh, empty set of decisions."""
    return {
        "version": DECISION_VERSION,
        "tx": {},
        "series": {},
        "merchant": {},
        "category": {},
        "note": {},
        # The categories the visitor invented in the sheet, under their own
        # names. A category is otherwise only real because a statement row, a
        # rename or a rule names it; one made up in the sheet and filed on a
        # single charge has nothing durable naming it, so it is kept here.
        "known": [],
        # Which categories the visitor has switched off. Kept here so it travels
        # with the backup file and lives in the same record as everything else
        # the visitor decided.
        "categories": {"off": [], "on": []},
        # The view the visitor last used. Not a decision about a charge, but it
        # travels with the backup for the same reason the switches do.
        "view": "",
    }


def _snapshot_of(row: dict) -> dict:
    return {
        "date": str(row.get("transaction_date") or "")[:10],
        "amount": f"{float(row.get('amount') or 0):.2f}",
        "description": _text(row.get("description")),
        "card": _text(row.get("card"), 60),
    }


def _clean_snapshot(value: Any) -> dict | None:
    if not isinstance(value, dict):
        return None
    return {
        "date": _text(value.get("date"), 10),
        "amount": _text(value.get("amount"), 20),
        "description": _text(value.get("description")),
        "card": _text(value.get("card"), 60),
    }


def _clean_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    seen: list[str] = []
    for name in value:
        label = _text(name, 60)
        if label and label not in seen:
            seen.append(label)
    return seen


def normalize_decisions(raw: Any) -> tuple[dict, int]:
    """Rebuild a decisions object from stored or imported JSON.

    Anything unreadable is dropped rather than raising: a half-written record
    must never stop the app from opening. Returns ``(decisions, dropped)`` so the
    caller can say how much was ignored.
    """
    out = empty_decisions()
    dropped = 0
    if not isinstance(raw, dict):
        return out, 0

    for tx_id, value in (raw.get("tx") or {}).items():
        if not isinstance(tx_id, str) or not tx_id or not isinstance(value, dict):
            dropped += 1
            continue
        category = _text(value.get("category"), 60)
        hidden = value.get("hidden") is True
        flow = value.get("flow") if value.get("flow") in DECIDABLE_FLOWS else ""
        repayment_for = _text(value.get("repaymentFor"), 60) if flow == "repayment" else ""
        # A repayment with no target would take the money out of income and put
        # it nowhere, so it is not an answer. The flow is dropped and the charge
        # falls back to what its statement said, which is safer than a row that
        # silently counts as neither.
        if flow == "repayment" and not repayment_for:
            flow = ""
        if not category and not hidden and not flow:
            dropped += 1
            continue
        out["tx"][tx_id] = {
            "category": category,
            "hidden": hidden,
            "flow": flow,
            # What a repayment pays back. Kept beside the flow because the pair
            # is the whole answer: "this is money back, against Rent".
            "repaymentFor": repayment_for,
            "merchant": _text(value.get("merchant")),
            "snapshot": _clean_snapshot(value.get("snapshot")),
            "at": _text(value.get("at"), 40),
        }

    for rule_id, value in (raw.get("series") or {}).items():
        if not isinstance(rule_id, str) or not rule_id or not isinstance(value, dict):
            dropped += 1
            continue
        payee = _text(value.get("payee"))
        category = _text(value.get("category"), 60)
        low = _cents(value.get("lowCents", value.get("low_cents")))
        high = _cents(value.get("highCents", value.get("high_cents")))
        flow = value.get("flow") if value.get("flow") in DECIDABLE_FLOWS else ""
        if not payee or (not category and value.get("hidden") is not True and flow != "repayment"):
            dropped += 1
            continue
        if high < low:
            dropped += 1
            continue
        cadence = value.get("cadence") if value.get("cadence") in CADENCES else "monthly"
        out["series"][rule_id] = {
            "payee": payee,
            # Which way the money goes. A payee that both bills and pays back is
            # two series, and the direction keeps a rule for the rent from
            # answering for the repayment of it.
            "direction": "in" if value.get("direction") == "in" else "out",
            # The person the bank named, so a change line can say "Venmo from
            # J Kim" long after the charges it was read from are gone.
            "counterparty": _text(value.get("counterparty"), 60),
            "cadence": cadence,
            "amountCents": _cents(value.get("amountCents", value.get("amount_cents")))
            or round((low + high) / 2),
            "lowCents": low,
            "highCents": high,
            "day": min(31, max(0, int(value.get("day") or 0))),
            "window": min(31, max(0, int(value.get("window") or 0))),
            "category": category,
            # A series can be a repayment too: the roommate's Venmo comes back
            # every month for the same half of the rent.
            "flow": flow,
            "repaymentFor": _text(value.get("repaymentFor"), 60) if flow == "repayment" else "",
            "hidden": value.get("hidden") is True,
            "at": _text(value.get("at"), 40),
        }

    for key, value in (raw.get("merchant") or {}).items():
        if not isinstance(key, str) or not key or not isinstance(value, dict):
            dropped += 1
            continue
        category = _text(value.get("category"), 60)
        hidden = value.get("hidden") is True
        if not category and not hidden:
            dropped += 1
            continue
        out["merchant"][key] = {"category": category, "hidden": hidden, "at": _text(value.get("at"), 40)}

    for source, target in (raw.get("category") or {}).items():
        name = _text(target, 60)
        if not isinstance(source, str) or not source or not name or source == name:
            dropped += 1
            continue
        out["category"][source] = name

    switches = raw.get("categories")
    if isinstance(switches, dict):
        out["categories"] = {"off": _clean_list(switches.get("off")), "on": _clean_list(switches.get("on"))}

    # Categories the visitor invented. Names only, in the order they were made,
    # so a backup made in one browser brings them back in another.
    if isinstance(raw.get("known"), list):
        out["known"] = _clean_list(raw["known"])

    if raw.get("view") in DECIDABLE_VIEWS:
        out["view"] = raw["view"]

    for tx_id, note in (raw.get("note") or {}).items():
        body = _text(note, 280)
        if not isinstance(tx_id, str) or not tx_id or not body:
            dropped += 1
            continue
        out["note"][tx_id] = body

    return out, dropped


def count_decisions(decisions: Any) -> int:
    """How many decisions are in the store, for the "Your changes" count."""
    d = decisions or empty_decisions()
    return (
        len(d.get("tx") or {})
        + len(d.get("series") or {})
        + len(d.get("merchant") or {})
        + len(d.get("category") or {})
        + len(d.get("note") or {})
        # A category the visitor invented is a change worth counting and worth
        # backing up: nothing in the statements would bring it back.
        + len(d.get("known") or [])
        # A switched-off category is a change worth counting and worth backing
        # up, but One-offs starting off is the default, not a visitor's change.
        + len((d.get("categories") or {}).get("off") or [])
    )


def has_decisions(decisions: Any) -> bool:
    return count_decisions(decisions) > 0


def _stamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def set_transaction_decision(decisions: Any, row: dict, patch: dict | None = None) -> dict:
    """Record a change to one charge. ``patch`` may set category, hidden or note."""
    next_decisions, _ = normalize_decisions(decisions)
    patch = patch or {}
    tx_id = row.get("tx_id")
    if not tx_id:
        return next_decisions
    current = next_decisions["tx"].get(tx_id) or {
        "category": "",
        "hidden": False,
        "flow": "",
        "merchant": merchant_key(row.get("description")),
        "snapshot": _snapshot_of(row),
        "at": "",
    }
    merged = dict(current)
    if "category" in patch:
        merged["category"] = _text(patch["category"], 60)
    if "hidden" in patch:
        merged["hidden"] = patch["hidden"] is True
    if "flow" in patch:
        merged["flow"] = patch["flow"] if patch["flow"] in DECIDABLE_FLOWS else ""
    # What a repayment pays back. It travels with the flow rather than beside it,
    # because a repayment with no target is not an answer: it would take the money
    # out of income and put it nowhere.
    if "repaymentFor" in patch:
        merged["repaymentFor"] = _text(patch["repaymentFor"], 60)
    if merged.get("flow") != "repayment":
        merged["repaymentFor"] = ""
    merged["merchant"] = current.get("merchant") or merchant_key(row.get("description"))
    merged["snapshot"] = current.get("snapshot") or _snapshot_of(row)
    merged["at"] = _stamp()

    if merged["category"] or merged["hidden"] or merged["flow"]:
        next_decisions["tx"][tx_id] = merged
    else:
        next_decisions["tx"].pop(tx_id, None)

    if "note" in patch:
        body = _text(patch["note"], 280)
        if body:
            next_decisions["note"][tx_id] = body
        else:
            next_decisions["note"].pop(tx_id, None)
    return next_decisions


def set_merchant_decision(decisions: Any, description: str, patch: dict | None = None) -> dict:
    """Record a change that covers every charge from one merchant.

    This is the blunt answer: every Venmo send, every cheque. It is kept for the
    merchants where that is right, and a series rule is what to reach for when it
    is not.
    """
    next_decisions, _ = normalize_decisions(decisions)
    patch = patch or {}
    key = merchant_key(description)
    if not key:
        return next_decisions
    current = next_decisions["merchant"].get(key) or {"category": "", "hidden": False, "at": ""}
    merged = dict(current)
    merged["at"] = _stamp()
    if "category" in patch:
        merged["category"] = _text(patch["category"], 60)
    if "hidden" in patch:
        merged["hidden"] = patch["hidden"] is True
    if merged["category"] or merged["hidden"]:
        next_decisions["merchant"][key] = merged
    else:
        next_decisions["merchant"].pop(key, None)
    return next_decisions


def set_series_decision(decisions: Any, series: dict, patch: dict | None = None) -> dict:
    """Save a repeating payment as a rule.

    The rule is the series' own numbers — payee, amount range, day window — so it
    applies to next month's charge before there are three of them to detect
    anything from. Its id is the series' id, so tapping the same series twice
    replaces the rule rather than stacking a second one on top.
    """
    next_decisions, _ = normalize_decisions(decisions)
    patch = patch or {}
    payee = _text((series or {}).get("payee_key"))
    if not payee:
        return next_decisions
    rule_id = _text((series or {}).get("id"), 160) or payee
    current = next_decisions["series"].get(rule_id) or {
        "payee": payee,
        "direction": "in" if (series or {}).get("direction") == "in" else "out",
        "counterparty": _text((series or {}).get("counterparty"), 60),
        "cadence": "monthly",
        "amountCents": _cents(series.get("amountCents", float(series.get("amount") or 0) * 100)),
        "lowCents": _cents(series.get("lowCents", float(series.get("amount_low") or 0) * 100)),
        "highCents": _cents(series.get("highCents", float(series.get("amount_high") or 0) * 100)),
        "day": int(series.get("day") or 0),
        "window": int(series.get("window") or DAY_WINDOW),
        "category": "",
        "flow": "",
        "repaymentFor": "",
        "hidden": False,
        "at": "",
    }
    merged = dict(current)
    merged["at"] = _stamp()
    if "category" in patch:
        merged["category"] = _text(patch["category"], 60)
    if "hidden" in patch:
        merged["hidden"] = patch["hidden"] is True
    if "flow" in patch:
        merged["flow"] = patch["flow"] if patch["flow"] in DECIDABLE_FLOWS else ""
    if "repaymentFor" in patch:
        merged["repaymentFor"] = _text(patch["repaymentFor"], 60)
    if merged.get("flow") != "repayment":
        merged["repaymentFor"] = ""
    # A repayment series is an answer on its own: the roommate's Venmo comes back
    # every month and there is no category to file it under, because it is money
    # back rather than money spent.
    if merged["category"] or merged["hidden"] or merged.get("flow") == "repayment":
        next_decisions["series"][rule_id] = merged
    else:
        next_decisions["series"].pop(rule_id, None)
    return next_decisions


def set_category_rename(decisions: Any, source: str, target: str) -> dict:
    """Rename a category everywhere it is shown."""
    next_decisions, _ = normalize_decisions(decisions)
    name = _text(target, 60)
    origin = _text(source, 60)
    if not origin:
        return next_decisions
    if not name or name == origin:
        next_decisions["category"].pop(origin, None)
    else:
        next_decisions["category"][origin] = name
    return next_decisions


def add_category(decisions: Any, name: str) -> dict:
    """Add a category the visitor invented in the sheet.

    It is stored as a name of its own, not as a rename of a built-in one: there
    is no bank wording underneath it to go back to, and nothing in the
    statements names it, so without this it would exist only on the charges it
    was filed on.
    """
    next_decisions, _ = normalize_decisions(decisions)
    label = _text(name, 60)
    if not label:
        return next_decisions
    if label not in next_decisions["known"]:
        next_decisions["known"].append(label)
    return next_decisions


def remove_decision(decisions: Any, kind: str, key: str) -> dict:
    """Drop a decision by kind and key."""
    next_decisions, _ = normalize_decisions(decisions)
    if kind not in DECISION_KINDS:
        return next_decisions
    next_decisions[kind].pop(key, None)
    return next_decisions


def rename_category(decisions: Any, category: str) -> str:
    """Apply a display rename. Unknown categories pass through untouched."""
    mapping = (decisions or {}).get("category") or {}
    return mapping.get(category, category)


def decision_for(decisions: Any, row: dict) -> dict:
    """The category and visibility a single charge ends up with.

    Precedence, most specific first: a decision on this charge, then the
    repeating payment it belongs to, then a decision on its merchant, then
    whatever the statements said. The same order the sheet offers, so what the
    visitor picked is what they get — and a one-off edit is never overwritten by
    a rule saved for the series around it.
    """
    d = decisions or empty_decisions()
    tx_id = row.get("tx_id")
    tx = (d.get("tx") or {}).get(tx_id) if tx_id else None
    key = merchant_key(row.get("description"))
    rule = series_rule_for(d, row)
    merchant = (d.get("merchant") or {}).get(key) if key else None
    note = (d.get("note") or {}).get(tx_id, "") if tx_id else ""
    # What the visitor said this money is. A charge's own answer wins, then the
    # repeating payment it belongs to, then its merchant — the same order the
    # category follows, so the two never disagree about who is in charge.
    flow = (tx or {}).get("flow") or (rule or {}).get("flow") or ""
    if flow == "repayment":
        repayment_for = (
            (tx or {}).get("repaymentFor")
            if (tx or {}).get("flow") == "repayment"
            else (rule or {}).get("repaymentFor", "")
        )
    else:
        repayment_for = ""
    return {
        "category": (tx or {}).get("category") or (rule or {}).get("category") or (merchant or {}).get("category") or "",
        "hidden": bool((tx or {}).get("hidden") or (rule or {}).get("hidden") or (merchant or {}).get("hidden")),
        # A flow is per charge: "this one was a transfer" is about this row, not
        # every row from the merchant.
        "flow": flow,
        # Which category a repayment pays back, for the row that is money back.
        "repaymentFor": repayment_for or "",
        "note": note,
        "merchant_key": key,
        "from_series": bool(not (tx or {}).get("category") and (rule or {}).get("category")),
        "series_id": (rule or {}).get("id", ""),
        "from_merchant": bool(
            not (tx or {}).get("category") and not (rule or {}).get("category") and (merchant or {}).get("category")
        ),
        "hidden_from_merchant": bool(not (tx or {}).get("hidden") and (merchant or {}).get("hidden")),
        "hidden_from_series": bool(not (tx or {}).get("hidden") and (rule or {}).get("hidden")),
        "from_series_flow": bool(not (tx or {}).get("flow") and (rule or {}).get("flow")),
    }


def list_decisions(decisions: Any) -> list[dict]:
    """Every decision, flattened for the "Your changes" list, newest first."""
    d, _ = normalize_decisions(decisions)
    rows: list[dict] = []
    for tx_id, value in d["tx"].items():
        rows.append(
            {
                "kind": "tx",
                "key": tx_id,
                "category": value["category"],
                "hidden": value["hidden"],
                "flow": value.get("flow") or "",
                "repaymentFor": value.get("repaymentFor") or "",
                "merchant": value.get("merchant"),
                "snapshot": value.get("snapshot"),
                "note": d["note"].get(tx_id, ""),
                "at": value.get("at"),
            }
        )
    for rule_id, value in d["series"].items():
        rows.append(
            {
                "kind": "series",
                "key": rule_id,
                "payee": value["payee"],
                "direction": value.get("direction", "out"),
                "counterparty": value.get("counterparty", ""),
                "cadence": value["cadence"],
                "amountCents": value["amountCents"],
                "lowCents": value["lowCents"],
                "highCents": value["highCents"],
                "day": value["day"],
                "window": value["window"],
                "category": value["category"],
                "flow": value.get("flow") or "",
                "repaymentFor": value.get("repaymentFor") or "",
                "hidden": value["hidden"],
                "at": value.get("at"),
            }
        )
    for key, value in d["merchant"].items():
        rows.append(
            {"kind": "merchant", "key": key, "category": value["category"], "hidden": value["hidden"], "at": value.get("at")}
        )
    for source, target in d["category"].items():
        rows.append({"kind": "category", "key": source, "category": target, "hidden": False, "at": ""})
    rows.sort(key=lambda row: (str(row.get("at") or ""), str(row.get("key") or "")), reverse=True)
    return rows


def export_decisions(decisions: Any) -> dict:
    """The JSON a visitor downloads: decisions only, never statement data."""
    d, _ = normalize_decisions(decisions)
    return {
        "app": "budget-app",
        "kind": "decisions",
        "version": DECISION_VERSION,
        "exported": datetime.now(timezone.utc).isoformat(),
        "decisions": d,
    }


def import_decisions(payload: Any) -> dict:
    """Read a downloaded decisions file back.

    Accepts the wrapper this app writes and a bare decisions object, so a file
    someone edited by hand still loads.
    """
    body = payload if isinstance(payload, dict) else None
    if body is None:
        return {"decisions": empty_decisions(), "dropped": 0, "ok": False}
    source = body["decisions"] if isinstance(body.get("decisions"), dict) else body
    decisions, dropped = normalize_decisions(source)
    looks_like_decisions = any(
        key in source for key in ("tx", "series", "merchant", "category", "note", "known", "categories")
    )
    return {"decisions": decisions, "dropped": dropped, "ok": looks_like_decisions}
