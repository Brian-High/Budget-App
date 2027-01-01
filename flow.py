"""What a transaction *is*: spending, income, a refund, a transfer or investing.

Mirrors ``web/js/flow.js``. A flow is decided in two passes: first from the row
itself (its direction, its sign and its description), then from what the
statements show together — a bank outflow that matches a card's "payment
received" credit is a transfer on both sides, and so is a move between two
uploaded accounts.

That second pass is what stops a card payment being counted as spending at the
bank and again as nothing on the card.
"""

from __future__ import annotations

import math
import re
from datetime import date

from bank_accounts import BANK, IN, OUT, is_bank_row
from investing import looks_like_investment

SPENDING = "spending"
INCOME = "income"
REFUND = "refund"
TRANSFER = "transfer"
INVESTING = "investing"
# Money someone sent back for something the visitor paid for.
REPAYMENT = "repayment"
FLOW_KINDS = (SPENDING, INCOME, REFUND, TRANSFER, INVESTING, REPAYMENT)

FLOW_LABELS = {
    SPENDING: "Spending",
    INCOME: "Income",
    REFUND: "Refund",
    TRANSFER: "Transfer",
    INVESTING: "Investing",
    REPAYMENT: "Repayment",
}

# How far apart two sides of one transfer may be posted, in days.
MATCH_WINDOW_DAYS = 5

# The bucket an unmatched bank-side card payment is counted under.
UNMATCHED_PAYMENT_CATEGORY = "Card payment (no statement)"

# Issuers a bank line can name, and the card names they stand for.
_ISSUER_WORDS = (
    ("CAPITAL ONE", ("capital one", "quicksilver", "journey", "venture", "savor")),
    ("CAPITALONE", ("capital one", "quicksilver", "journey", "venture", "savor")),
    ("DISCOVER", ("discover",)),
    ("AMEX", ("amex", "american express")),
    ("AMERICAN EXPRESS", ("amex", "american express")),
    ("CHASE", ("chase", "sapphire", "freedom")),
    ("CITI", ("citi",)),
    ("BARCLAYS", ("barclays",)),
    ("SYNCHRONY", ("synchrony",)),
    ("WELLS FARGO", ("wells fargo",)),
    ("BANK OF AMERICA", ("bank of america",)),
)

# A line that names a move between the owner's own accounts.
_OWN_ACCOUNT_MOVE = re.compile(
    r"\bTRANSFER\b|\bXFER\b|\bONLINE BANKING\b|\bMOBILE BANKING\b|\bTO SAVINGS\b|\bFROM SAVINGS\b|\bTO CHECKING\b|\bFROM CHECKING\b"
)

# Money arriving that is a paycheque or interest rather than a refund.
_INCOME_WORDS = re.compile(
    r"\b(DIRECT DEP|DIR DEP|PAYROLL|SALARY|PAYCHECK|WAGES|INTEREST|DIVIDEND|TAX REFUND|IRS|STATE REFUND|PENSION|ANNUITY|SOC SEC|SOCIAL SECURITY|BENEFIT)\b"
)

# A merchant handing money back.
_REFUND_WORDS = re.compile(r"\b(REFUND|RETURN|REVERSAL|CREDIT ADJUSTMENT|REIMBURS\w*|CHARGEBACK)\b")

# A payment word, for a line that already names an issuer.
_PAYMENT_WORD = re.compile(r"\b(PAYMENT|PYMT|EPAYMENT|PMT|AUTOPAY|AUTO PAY)\b")

# The card-side reading, kept in step with payments.js.
_PAYMENT_PHRASES = (
    re.compile(r"^(AMEX|AMERICAN EXPRESS|DISCOVER|CHASE|CITI|CAPITAL ONE|BARCLAYS|SYNCHRONY)\b.*\b(PAYMENT|PYMT|EPAYMENT)\b"),
    re.compile(r"\b(PAYMENT|PYMT|EPAYMENT)\b\s*(THANK YOU|RECEIVED|POSTED|-)"),
    re.compile(r"^(AUTOPAY|AUTO PAY)\b"),
    re.compile(r"\b(ONLINE|MOBILE|INTERNET)\s+(BANKING\s+)?(PAYMENT|TRANSFER)\b"),
    re.compile(r"\bTRANSFER\b.*\b(TO|FROM)\b\s+(CHECKING|SAVINGS|ACCOUNT)\b"),
    re.compile(r"\bBALANCE TRANSFER\b"),
    re.compile(r"^PAYMENT\b"),
    re.compile(r"^THANK YOU\b"),
    re.compile(r"^(CARDMEMBER|CARD MEMBER)\b"),
)

_BILL_WORDS_FOR_PAYMENT = (
    "BILL",
    "UTILITY",
    "UTILITIES",
    "INSURANCE",
    "RENT",
    "MORTGAGE",
    "LOAN",
    "TUITION",
    "TAX",
    "SUBSCRIPTION",
    "MEMBERSHIP",
    "INVOICE",
)

_PAYMENT_WORDS = (
    "PAYMENT",
    "PYMT",
    "AUTOPAY",
    "AUTO PAY",
    "THANK YOU",
    "TRANSFER",
    "ONLINE BANKING",
    "BALANCE TRANSFER",
    "CASH ADVANCE",
)


def _upper(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).upper().strip()


def looks_like_payment(description) -> bool:
    """Mirror of payments.js ``looksLikePayment``."""
    text = _upper(description)
    if not text:
        return False
    if any(re.search(rf"\b{word}\b", text) for word in _BILL_WORDS_FOR_PAYMENT):
        return False
    if any(pattern.search(text) for pattern in _PAYMENT_PHRASES):
        return True
    words = [word for word in text.split(" ") if word]
    if len(words) > 3:
        return False
    return any(re.search(rf"\b{word}\b", text) for word in _PAYMENT_WORDS)


def issuer_hints(description) -> list[str]:
    """The issuers a description names, as lowercase card-name hints."""
    text = _upper(description)
    hints: list[str] = []
    for needle, names in _ISSUER_WORDS:
        if needle in text:
            for name in names:
                if name not in hints:
                    hints.append(name)
    return hints


def looks_like_own_account_move(description) -> bool:
    return bool(_OWN_ACCOUNT_MOVE.search(_upper(description)))


def looks_like_card_payment(description) -> bool:
    """True when a line reads like a payment to a card rather than a bill.

    Two things must line up. A line that names an issuer *and* a payment word is
    a card payment. A line with no issuer has to read like one through
    ``looks_like_payment``, which already knows that "RENT PAYMENT" and "WATER
    BILL PAYMENT" are bills and that "VENMO PAYMENT TO MARCUS" is money to a
    person, not to a card. A move between the owner's own accounts, a refund and
    an income line are never card payments, however they are worded.
    """
    text = _upper(description)
    if not text:
        return False
    if looks_like_own_account_move(text):
        return False
    if _REFUND_WORDS.search(text) or _INCOME_WORDS.search(text):
        return False
    if issuer_hints(text):
        return bool(_PAYMENT_WORD.search(text))
    return looks_like_payment(text)


def looks_like_income(description) -> bool:
    text = _upper(description)
    if not text:
        return False
    if _REFUND_WORDS.search(text):
        return False
    return bool(_INCOME_WORDS.search(text))


def _amount_of(row) -> float:
    try:
        return float(row.get("amount") or 0)
    except (TypeError, ValueError):
        return 0.0


def _direction_of(row) -> str:
    return str(row.get("direction") or "")


def flow_from_row(row) -> tuple[str, str]:
    """The flow a row's own text and direction imply, before any matching."""
    amount = _amount_of(row)
    direction = _direction_of(row)
    description = row.get("description") or ""
    bank = is_bank_row(row)
    outgoing = direction == OUT if direction else amount > 0
    incoming = direction == IN if direction else amount < 0

    if bank:
        if incoming:
            if looks_like_card_payment(description):
                return TRANSFER, "card payment received"
            if looks_like_own_account_move(description):
                return TRANSFER, "own account move"
            if looks_like_income(description):
                return INCOME, "income"
            if _REFUND_WORDS.search(_upper(description)):
                return REFUND, "merchant refund"
            return INCOME, "money in"
        if looks_like_card_payment(description):
            return TRANSFER, "card payment sent"
        if looks_like_own_account_move(description):
            return TRANSFER, "own account move"
        # Money leaving for a brokerage is not a bill and not a move between two
        # accounts the app can see, so it gets its own kind. The direction comes
        # from the row, never from the description: a bank writes "Withdrawal to
        # ROBINHOOD" for a contribution, where "withdrawal" means the money left
        # checking.
        if looks_like_investment(description, direction=OUT):
            return INVESTING, "money invested"
        return SPENDING, "money out"

    if incoming:
        if looks_like_payment(description) or looks_like_card_payment(description):
            return TRANSFER, "card payment received"
        return REFUND, "merchant refund"
    if outgoing:
        return SPENDING, "purchase"
    return SPENDING, "zero"


def _day_number(iso) -> int | None:
    match = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(iso or "").strip())
    if not match:
        return None
    return date(int(match.group(1)), int(match.group(2)), int(match.group(3))).toordinal()


def _money(value) -> str:
    try:
        return f"{abs(float(value)):.2f}"
    except (TypeError, ValueError):
        return ""


def _card_names(row) -> list[str]:
    return [str(row.get("card") or "").lower(), *issuer_hints(row.get("description"))]


def _issuer_agrees(bank_row, card_row) -> bool:
    hints = issuer_hints(bank_row.get("description"))
    if not hints:
        return False
    names = _card_names(card_row)
    return any(hint in name or name in hint for hint in hints for name in names if name)


def _tx_key(row) -> str:
    """A key for one row that is unique even without a ``tx_id``.

    The fallback is the row's whole identity — date, amount, description and
    account — because a description and a date alone are not unique: the sample
    has a CHIPOTLE charge on the checking account and another on the Journey card
    the same day, and a key without the amount and the card would merge them.
    """
    tx_id = str(row.get("tx_id") or "")
    if tx_id:
        return tx_id
    return "\u0001".join(
        (
            str(row.get("transaction_date") or "")[:10],
            f"{_amount_of(row):.2f}",
            str(row.get("description") or ""),
            str(row.get("card") or ""),
            str(row.get("account_kind") or ""),
        )
    )


def _row_key(row, index: int) -> str:
    """A key for one row that is unique even without a ``tx_id``.

    A description alone is not unique — twelve "DISCOVER PAYMENT" rows in a year
    — so a row with no id would otherwise claim one match and block the other
    eleven. The index in the input is the tie-break of last resort.
    """
    if row.get("tx_id"):
        return f"id:{row['tx_id']}"
    return f"row:{index}:{row.get('transaction_date') or ''}:{row.get('description') or ''}:{row.get('amount') or ''}"


def match_card_payments(rows, *, window_days: int = MATCH_WINDOW_DAYS) -> list[dict]:
    """Pair a bank outflow with a card credit of the same amount within a few days."""
    bank_side = []
    card_side = []
    for row in rows or []:
        kind, _reason = flow_from_row(row)
        if kind != TRANSFER:
            continue
        if is_bank_row(row):
            if _direction_of(row) == OUT or _amount_of(row) > 0:
                bank_side.append(row)
        elif _amount_of(row) < 0:
            card_side.append(row)

    candidates = []
    for bank_index, bank in enumerate(bank_side):
        amount = _money(bank.get("amount"))
        bank_day = _day_number(bank.get("transaction_date"))
        if not amount or bank_day is None:
            continue
        for card_index, card in enumerate(card_side):
            if _money(card.get("amount")) != amount:
                continue
            card_day = _day_number(card.get("transaction_date"))
            if card_day is None:
                continue
            days = abs(card_day - bank_day)
            if days > window_days:
                continue
            candidates.append(
                {
                    "bank": bank,
                    "card": card,
                    "days": days,
                    "hinted": _issuer_agrees(bank, card),
                    "bank_key": _row_key(bank, bank_index),
                    "card_key": _row_key(card, card_index),
                }
            )

    candidates.sort(
        key=lambda item: (
            item["days"],
            -int(item["hinted"]),
            str(item["bank"].get("transaction_date") or ""),
            _tx_key(item["bank"]),
        )
    )

    used_bank: set[str] = set()
    used_card: set[str] = set()
    pairs = []
    for candidate in candidates:
        if candidate["bank_key"] in used_bank or candidate["card_key"] in used_card:
            continue
        used_bank.add(candidate["bank_key"])
        used_card.add(candidate["card_key"])
        pairs.append(candidate)
    return pairs


def match_account_transfers(
    rows,
    *,
    window_days: int = MATCH_WINDOW_DAYS,
    exclude=None,
) -> list[dict]:
    """Pair a move out of one uploaded account with the matching move into another."""
    skip = {_tx_key(row) for row in (exclude or [])}
    bank_rows = [
        row
        for row in rows or []
        if is_bank_row(row) and flow_from_row(row)[0] == TRANSFER and _tx_key(row) not in skip
    ]
    outs = [row for row in bank_rows if _direction_of(row) == OUT or _amount_of(row) > 0]
    ins = [row for row in bank_rows if _direction_of(row) == IN or _amount_of(row) < 0]

    candidates = []
    for out_index, out in enumerate(outs):
        if not looks_like_own_account_move(out.get("description")):
            continue
        amount = _money(out.get("amount"))
        out_day = _day_number(out.get("transaction_date"))
        if not amount or out_day is None:
            continue
        for in_index, into in enumerate(ins):
            if str(into.get("card")) == str(out.get("card")):
                continue
            if _money(into.get("amount")) != amount:
                continue
            in_day = _day_number(into.get("transaction_date"))
            if in_day is None:
                continue
            days = abs(in_day - out_day)
            if days > window_days:
                continue
            candidates.append(
                {
                    "out": out,
                    "into": into,
                    "days": days,
                    "out_key": _row_key(out, out_index),
                    "in_key": _row_key(into, in_index),
                }
            )

    candidates.sort(
        key=lambda item: (
            item["days"],
            str(item["out"].get("transaction_date") or ""),
            _tx_key(item["out"]),
        )
    )

    used_out: set[str] = set()
    used_in: set[str] = set()
    pairs = []
    for candidate in candidates:
        if candidate["out_key"] in used_out or candidate["in_key"] in used_in:
            continue
        used_out.add(candidate["out_key"])
        used_in.add(candidate["in_key"])
        pairs.append(candidate)
    return pairs


class FlowModel:
    """Every row's flow, the pairs that made two rows a transfer, and the rest."""

    def __init__(self, flows, pairs, unmatched_payments, counts):
        self.flows = flows
        self.pairs = pairs
        self.unmatched_payments = unmatched_payments
        self.counts = counts

    def flow_for(self, row) -> dict | None:
        return self.flows.get(_tx_key(row))


def build_flow_model(rows=None, *, flow_for=None, repayment_for=None) -> FlowModel:
    """Every row's flow, plus the pairs that made two rows a transfer.

    ``flow_for`` may override a row's flow (the visitor's own answer). A decision
    wins over both passes, so a visitor can always correct the guess, and an
    overridden row takes no part in matching. A repayment is settled the same
    way: it is money coming back, not the other half of a transfer, so letting
    the matcher claim it would undo the visitor's answer. ``repayment_for`` says
    which category it pays back.
    """
    rows = list(rows or [])
    flows: dict[str, dict] = {}
    open_rows = []
    for row in rows:
        override = ""
        if flow_for is not None:
            override = str(flow_for(row) or "")
        if override in FLOW_KINDS:
            target = ""
            if override == REPAYMENT and repayment_for is not None:
                target = str(repayment_for(row) or "")
            flows[_tx_key(row)] = {
                "kind": override,
                "reason": "your choice",
                "decided": True,
                # Which category the money is coming back for. Every total reads
                # this to know what to reduce; a repayment with no target
                # reduces nothing.
                "repayment_for": target,
            }
        else:
            open_rows.append(row)

    card_pairs = match_card_payments(open_rows)
    pair_for: dict[str, dict] = {}
    for pair in card_pairs:
        pair_for[_tx_key(pair["bank"])] = {"with": pair["card"], "kind": "card", "days": pair["days"]}
        pair_for[_tx_key(pair["card"])] = {"with": pair["bank"], "kind": "card", "days": pair["days"]}

    account_pairs = match_account_transfers(
        open_rows, exclude=[pair["bank"] for pair in card_pairs]
    )
    for pair in account_pairs:
        pair_for[_tx_key(pair["out"])] = {"with": pair["into"], "kind": "account", "days": pair["days"]}
        pair_for[_tx_key(pair["into"])] = {"with": pair["out"], "kind": "account", "days": pair["days"]}

    for row in open_rows:
        key = _tx_key(row)
        paired = pair_for.get(key)
        if paired:
            flows[key] = {
                "kind": TRANSFER,
                "reason": f"matched {'card payment' if paired['kind'] == 'card' else 'account transfer'}",
                "matched": True,
                "days": paired["days"],
            }
            continue
        kind, reason = flow_from_row(row)
        flows[key] = {"kind": kind, "reason": reason, "matched": False}

    unmatched_payments = []
    for row in open_rows:
        key = _tx_key(row)
        flow = flows.get(key)
        if not flow or flow.get("matched"):
            continue
        if not is_bank_row(row):
            continue
        if flow["kind"] != TRANSFER:
            continue
        if not looks_like_card_payment(row.get("description")):
            continue
        hints = issuer_hints(row.get("description"))
        hint = (
            f"Upload your {hints[0].title()} statements to see what this was"
            if hints
            else "Upload the card's statements to see what this was"
        )
        flows[key] = {
            "kind": SPENDING,
            "reason": "card payment with no statement",
            "matched": False,
            "unmatched_payment": True,
            "category": UNMATCHED_PAYMENT_CATEGORY,
            "hint": hint,
        }
        unmatched_payments.append(
            {
                "row": row,
                "hints": hints,
                "category": UNMATCHED_PAYMENT_CATEGORY,
                "hint": hint,
            }
        )

    counts = {
        SPENDING: 0,
        INCOME: 0,
        REFUND: 0,
        TRANSFER: 0,
        INVESTING: 0,
        REPAYMENT: 0,
        "matched": 0,
        "unmatched": 0,
    }
    for flow in flows.values():
        counts[flow["kind"]] = counts.get(flow["kind"], 0) + 1
        if flow.get("matched"):
            counts["matched"] += 1
    counts["unmatched"] = len(unmatched_payments)

    return FlowModel(flows, [*card_pairs, *account_pairs], unmatched_payments, counts)
