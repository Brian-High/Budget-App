"""Bank (checking / savings) statements: detection, masking, and signs.

Mirrors ``web/js/bank_accounts.js``. A statement is either a credit card's or a
bank account's, and the two read differently: a card export lists charges as
positive amounts, while a bank export lists withdrawals and deposits with a
running balance after each row, and the amount's sign means nothing until you
know which convention the bank used.

Two rules this module exists to keep:

  - an account number is never carried further than its last four digits;
  - one internal sign convention: ``out`` is money leaving the account and is
    stored positive, ``in`` is money arriving and is stored negative, with the
    direction written on the row so nothing downstream has to re-derive it.
"""

from __future__ import annotations

import math
import re

CARD = "card"
BANK = "bank"
ACCOUNT_KINDS = (CARD, BANK)

OUT = "out"
IN = "in"

ACCOUNT_KIND_LABELS = {CARD: "Card", BANK: "Bank account"}

BANK_SPENDING_NOTE = "Bank accounts are imported; spending from them is coming next."

_CARD_HEADER_SIGNALS = (
    "appears on your statement",
    "card member",
    "cardholder",
    "card no",
    "card number",
)

# "New Balance", "Previous Balance", "Balance Due" and friends are statement
# summaries, not a per-row running balance, so they never mean a bank file.
_SUMMARY_BALANCE = re.compile(
    r"(due|new|previous|prior|statement|minimum|available|credit limit|beginning|ending|opening|closing|carried)"
)

# Type-column words for money leaving the account. Payment counts as out on a
# bank statement: it is the payment to a card, not money arriving.
_OUT_TYPE_WORDS = re.compile(
    r"\b(debit|withdraw\w*|dr|payment|purchase|charge|fees?|checks?|cheque|atm|bill|pos|transfer to)\b"
)

# Type-column words for money arriving.
_IN_TYPE_WORDS = re.compile(
    r"\b(credit|deposit\w*|cr|refund|interest|dividend|return|reversal|reimburse\w*|payroll|transfer from)\b"
)

_ACCOUNT_HEADER = re.compile(r"account\s*(number|no\.?|#|num)", re.IGNORECASE)


def account_kind_label(kind: str | None) -> str:
    return ACCOUNT_KIND_LABELS[BANK if kind == BANK else CARD]


def is_balance_header(value: str | None) -> bool:
    """True when a header names a running balance rather than a statement total."""
    low = str(value or "").lower().strip()
    if not re.search(r"\bbalance\b", low):
        return False
    return not _SUMMARY_BALANCE.search(low)


def direction_from_type(value: str | None) -> str:
    """Which way a bank's Type column says the money went.

    Empty for a type that names no direction ("Sale", "Transfer"), so the caller
    falls back to the amount's own sign instead of guessing.
    """
    text = str(value or "").lower().strip()
    if not text:
        return ""
    # "Credit Card Payment" is money out, so the out words are tested first.
    if _OUT_TYPE_WORDS.search(text):
        return OUT
    if _IN_TYPE_WORDS.search(text):
        return IN
    return ""


def direction_for_amount(amount: float | None) -> str:
    """The direction a signed amount already means: positive is out."""
    if amount is None:
        return ""
    value = float(amount)
    if not math.isfinite(value) or value == 0:
        return ""
    return OUT if value > 0 else IN


def mask_account_number(value: str | None) -> str:
    """The last four digits of an account or card number, and nothing else."""
    digits = re.sub(r"\D+", "", str(value or ""))
    return digits[-4:] if digits else ""


def first_last4(rows) -> str:
    for row in rows or []:
        digits = mask_account_number(
            row.get("card_last4") if isinstance(row, dict) else getattr(row, "card_last4", "")
        )
        if digits:
            return digits
    return ""


def bank_account_name(base: str | None, last4: str | None) -> str:
    """A bank account's display name: the file's own name plus its last four.

    "Checking" + 3756 reads "Checking ••3756", so two accounts at the same bank
    stay apart. The visitor can rename it from Statements like a card.
    """
    digits = mask_account_number(last4)
    name = str(base or "").strip()
    if not name or name.isdigit():
        name = "Bank account"
    if not digits:
        return name
    if digits in name:
        return name
    return f"{name} ••{digits}"


def _header_lows(headers) -> list[str]:
    return [str(header or "").lower().strip() for header in (headers or []) if str(header or "").strip()]


def _type_header_name(headers) -> str | None:
    for header in headers or []:
        low = str(header or "").lower().strip()
        if low in {"type", "transaction type", "trans type"}:
            return header
    return None


def detect_account_kind(
    *,
    headers=None,
    rows=None,
    columns=None,
) -> tuple[str, str]:
    """Return ``(kind, reason)`` for a statement's headers.

    Order matters, strongest signal first: a per-row balance column, a
    deposit/withdrawal pair, a Type column whose values actually say
    debit/credit, then the header names themselves. A card statement's own
    headers ("Appears On Your Statement As", "Card Member", "Card No.") keep a
    card export a card even though it also has an account number.
    """
    lows = _header_lows(headers)
    has_part = lambda part: any(part in low for low in lows)  # noqa: E731

    if columns and columns.get("balance"):
        return BANK, "balance column"
    if any(is_balance_header(low) for low in lows):
        return BANK, "balance column"

    if has_part("withdrawal") and (has_part("deposit") or has_part("credit")):
        return BANK, "deposit and withdrawal columns"
    if has_part("money out") and has_part("money in"):
        return BANK, "deposit and withdrawal columns"

    type_header = _type_header_name(headers)
    if type_header and rows:
        values = [str(row.get(type_header) or "").strip() for row in rows]
        values = [value for value in values if value]
        named = sum(1 for value in values if direction_from_type(value))
        # Most of the file has to say so; one odd row is not a bank account.
        if named > 0 and named >= math.ceil(len(values) * 0.6):
            return BANK, "debit/credit type column"

    if any(part in low for part in _CARD_HEADER_SIGNALS for low in lows):
        return CARD, "card statement headers"
    if "trans. date" in lows or (has_part("post date") and has_part("trans")):
        return CARD, "card statement headers"

    if has_part("account number") and (has_part("description") or has_part("payee")):
        return BANK, "bank header names"

    return CARD, "default"


def is_bank_row(row) -> bool:
    kind = row.get("account_kind") if isinstance(row, dict) else getattr(row, "account_kind", "")
    return str(kind or "") == BANK


def spending_rows(rows):
    """Only the rows that may count as spending.

    Until bank spending arrives in a later step, a bank account's rows are
    imported, listed and covered but left out of every total.
    """
    return [row for row in (rows or []) if not is_bank_row(row)]


# ---------- masking an account number before anything is stored ----------


def _pick_delimiter(text: str) -> str:
    sample = "\n".join(str(text or "").splitlines()[:40])
    tabs = sample.count("\t")
    semis = sample.count(";")
    commas = sample.count(",")
    if tabs > commas and tabs >= semis:
        return "\t"
    return ";" if semis > commas else ","


def _scan_cells(text: str, delimiter: str) -> list[list[tuple[int, int, str]]]:
    """Cell spans for one CSV text, so a value can be replaced without rewriting
    the rest of the file: quoting, spacing and line endings all survive.

    A span is the value inside a cell's quotes when it has them, so a masked
    value keeps the quoting the file was written with. Leading and trailing
    spaces stay outside it, which keeps a padded column padded.
    """
    rows: list[list[tuple[int, int, int, int, str]]] = []
    row: list[tuple[int, int, int, int, str]] = []
    state = {"start": 0, "value_start": 0, "value_end": 0}
    index = 0
    quoted = False

    def begin(at: int) -> None:
        state["start"] = at
        state["value_start"] = at
        state["value_end"] = at

    def push(end: int) -> None:
        row.append(
            (state["start"], end, state["value_start"], state["value_end"], text[state["start"] : end])
        )

    begin(0)
    while index < len(text):
        ch = text[index]
        if quoted:
            if ch == '"':
                if text[index + 1 : index + 2] == '"':
                    index += 2
                    continue
                quoted = False
                state["value_end"] = index
                index += 1
                continue
            if ch != " " or state["value_end"] != state["value_start"]:
                state["value_end"] = index + 1
            index += 1
            continue
        if ch == '"':
            quoted = True
            if state["value_start"] == state["value_end"]:
                state["value_start"] = index + 1
            state["value_end"] = index + 1
            index += 1
            continue
        if ch == delimiter:
            push(index)
            begin(index + 1)
            index += 1
            continue
        if ch in "\r\n":
            push(index)
            rows.append(row)
            row = []
            index += 2 if ch == "\r" and text[index + 1 : index + 2] == "\n" else 1
            begin(index)
            continue
        if ch != " " or state["value_end"] != state["value_start"]:
            state["value_end"] = index + 1
        index += 1
    push(len(text))
    rows.append(row)
    return rows


def _unquote(raw: str) -> str:
    text = str(raw or "").strip()
    if len(text) >= 2 and text.startswith('"') and text.endswith('"'):
        return text[1:-1].replace('""', '"')
    return text


def mask_csv_account_numbers(text: str) -> str:
    """Replace every account number in a statement's text with its last four.

    Called on the way in, before the bytes are stored, so the saved copy never
    holds a full number. It rewrites only the account-number cells (and an
    "Account Number: …" line above the header), leaving every other byte of the
    file alone, and it is idempotent: a file already masked comes back unchanged.
    """
    src = str(text or "")
    if not src:
        return src
    delimiter = _pick_delimiter(src)
    rows = _scan_cells(src, delimiter)
    edits: list[tuple[int, int, str]] = []

    header_idx = -1
    account_col = -1
    for index, cells in enumerate(rows[:30]):
        # A real header is a row of several column names. A line above it that
        # reads "Account Number: 62913756" is one cell, and is masked as preamble.
        if len(cells) < 2:
            continue
        for col, cell in enumerate(cells):
            if _ACCOUNT_HEADER.search(_unquote(cell[4])):
                header_idx = index
                account_col = col
                break
        if header_idx >= 0:
            break

    if header_idx >= 0:
        for cells in rows[header_idx + 1 :]:
            if account_col >= len(cells):
                continue
            _, _, value_start, value_end, raw = cells[account_col]
            digits = re.sub(r"\D+", "", _unquote(raw))
            if len(digits) <= 4:
                continue
            edits.append((value_start, value_end, digits[-4:]))

    # A bank sometimes puts the account number in a line above the header.
    preamble_end = len(rows) if header_idx < 0 else header_idx
    for cells in rows[:preamble_end]:
        for _, _, value_start, value_end, raw in cells:
            if not _ACCOUNT_HEADER.search(_unquote(raw)):
                continue
            digits = re.sub(r"\D+", "", _unquote(raw))
            if len(digits) <= 4:
                continue
            edits.append((value_start, value_end, re.sub(r"\d+", digits[-4:], _unquote(raw))))

    # The same line may sit in one cell while the header spans several, in which
    # case there is no preamble row before it: look at the header row too.
    if header_idx >= 0 and account_col < 0:
        for _, _, value_start, value_end, raw in rows[header_idx]:
            digits = re.sub(r"\D+", "", _unquote(raw))
            if not _ACCOUNT_HEADER.search(_unquote(raw)) or len(digits) <= 4:
                continue
            edits.append((value_start, value_end, re.sub(r"\d+", digits[-4:], _unquote(raw))))

    if not edits:
        return src
    edits.sort()
    out: list[str] = []
    cursor = 0
    for start, end, replacement in edits:
        if start < cursor:
            continue
        out.append(src[cursor:start])
        out.append(replacement)
        cursor = end
    out.append(src[cursor:])
    return "".join(out)
