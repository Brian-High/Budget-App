"""Money moved into an investment account, and the words that give it away.

Mirrors ``web/js/investing.js``. A brokerage transfer is neither spending nor a
move between two accounts the app can see: the money left the checking account
and went somewhere the app has no statement for. So it is its own flow,
``investing``.

Detection is deliberately narrow. A word has to mean a place to invest, with
three traps the tests pin:

  - "FIDELITY" alone is also an insurance company and a title company, so it
    only counts when the line also reads like a transfer into an account.
  - money *arriving* from a brokerage is a withdrawal, not a contribution.
  - a broker's own fee, or a sale, is not money invested.
"""

from __future__ import annotations

import re

# A place whose name alone means investing.
INVESTING_PLACES = (
    "ROBINHOOD",
    "FIDELITY INVESTMENTS",
    "FIDELITY BROKERAGE",
    "VANGUARD",
    "CHARLES SCHWAB",
    "SCHWAB",
    "E*TRADE",
    "ETRADE",
    "E TRADE",
    "WEBULL",
    "BETTERMENT",
    "WEALTHFRONT",
    "ACORNS",
    "STASH",
    "M1 FINANCE",
    "COINBASE",
    "KRAKEN",
    "BINANCE",
    "MERRILL",
    "TD AMERITRADE",
    "AMERITRADE",
    "INTERACTIVE BROKERS",
    "SOFI INVEST",
    "PUBLIC.COM",
)

# A firm that also sells something else, so its name has to be paired with a
# transfer reading. "FIDELITY" is an insurer and a title company too.
INVESTING_PLACES_NEEDING_CONTEXT = ("FIDELITY",)

# Words that mean an account rather than a shop.
_INVESTING_ACCOUNT_WORDS = re.compile(
    r"\b(BROKERAGE|INVESTMENT|INVESTMENTS|INVESTING|IRA|ROTH|401K|401\(K\)|403B|BROKER|TRADING|SECURITIES|MUTUAL FUND|ETF)\b"
)

# The words a contribution reads with: a transfer into, not a purchase from.
_TRANSFER_READING = re.compile(
    r"\b(TRANSFER|XFER|CONTRIBUTION|CONTRIB|DEPOSIT|BUY|PURCHASE|ACH|AUTOMATIC|AUTO|ONLINE|RECURRING|INVEST)\b"
)

# Selling, withdrawing or collecting a dividend is money coming back.
_COMING_BACK = re.compile(r"\b(SELL|SALE|WITHDRAWAL|WITHDRAW|REDEMPTION|DIVIDEND|INTEREST)\b")

# A broker's fee is a cost, not money invested.
_BROKER_FEE = re.compile(r"\b(FEE|FEES|COMMISSION)\b")


def _upper(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).upper().strip()


def _pattern_for(name: str) -> re.Pattern[str]:
    escaped = re.escape(name)
    # A word boundary either side, so "STASH" does not match "STASHHOUSE" and
    # "MERRILL" does not match a street name.
    return re.compile(rf"(^|[^A-Z0-9]){escaped}($|[^A-Z0-9])")


_PLACE_PATTERNS = tuple((name, _pattern_for(name)) for name in INVESTING_PLACES)
_CONTEXT_PATTERNS = tuple(
    (name, _pattern_for(name)) for name in INVESTING_PLACES_NEEDING_CONTEXT
)


def _first_place(text: str) -> str:
    for name, pattern in _PLACE_PATTERNS:
        if pattern.search(text):
            return name
    return ""


def looks_like_investment(description) -> bool:
    """True when a description names a brokerage and reads like money going in.

    Direction is the caller's job: this asks only what the line says.
    """
    text = _upper(description)
    if not text:
        return False
    if _COMING_BACK.search(text) or _BROKER_FEE.search(text):
        return False
    if _first_place(text):
        return True
    # A firm that also sells insurance has to read like a transfer into an
    # account: "FIDELITY INSURANCE PREMIUM" is a bill, not a contribution.
    if any(pattern.search(text) for _name, pattern in _CONTEXT_PATTERNS):
        return bool(_TRANSFER_READING.search(text)) and not re.search(r"\bINSURANCE\b", text)
    # An account word with no firm named: "BROKERAGE TRANSFER", "ROTH IRA
    # CONTRIBUTION".
    return bool(_INVESTING_ACCOUNT_WORDS.search(text))


def _title_case(value: str) -> str:
    text = value.lower()
    text = re.sub(r"\b[a-z]", lambda m: m.group(0).upper(), text)
    return re.sub(r"\b(e|m1|td|jp)\b", lambda m: m.group(0).upper(), text)


def investment_name(description) -> str:
    """The brokerage a description names, for a caption, or ""."""
    text = _upper(description)
    place = _first_place(text)
    if place:
        return _title_case(place)
    if any(pattern.search(text) for _name, pattern in _CONTEXT_PATTERNS):
        return "Fidelity"
    return ""
