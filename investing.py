"""Money moved into an investment account, and the words that give it away.

Mirrors ``web/js/investing.js``. A brokerage transfer is neither spending nor a
move between two accounts the app can see: the money left the checking account
and went somewhere the app has no statement for. So it is its own flow,
``investing``.

Two questions, kept apart:

  which way did the money go?   the caller answers this, from the bank's own
                                Type column (Debit/Credit), never from words in
                                the description. A Capital One 360 export writes
                                "Withdrawal to ROBINHOOD" for a contribution, so
                                "Withdrawal" there means money left the checking
                                account — the opposite of what it means at a
                                broker.
  does this name a place to invest?   this module answers this, from the
                                description alone.

The traps the tests pin:

  - "FIDELITY" alone is also an insurance company and a title company, so it
    needs a reading that says money went to an account.
  - money *arriving* from a brokerage is a withdrawal, not a contribution, and
    the caller never asks about money coming in.
  - a sale, a redemption or a broker's fee is not money invested.
  - a "Cash App Cash" debit is not a crypto purchase.
"""

from __future__ import annotations

import re

# Firms whose name alone means investing, because no other business shares it.
INVESTING_PLACES = (
    # The brokerages and robo-advisors people actually use.
    "ROBINHOOD",
    "VANGUARD",
    "CHARLES SCHWAB",
    "SCHWAB",
    "E*TRADE",
    "ETRADE",
    "E TRADE",
    "MORGAN STANLEY",
    "TD AMERITRADE",
    "AMERITRADE",
    "MERRILL LYNCH",
    "MERRILL EDGE",
    "INTERACTIVE BROKERS",
    "IBKR",
    "WEBULL",
    "PUBLIC.COM",
    "PUBLIC INVEST",
    "SOFI INVEST",
    "ALLY INVEST",
    "WEALTHFRONT",
    "BETTERMENT",
    "M1 FINANCE",
    "FUNDRISE",
    "EMPOWER",
    "T. ROWE PRICE",
    "T ROWE PRICE",
    "EDWARD JONES",
    "JPMORGAN SELF-DIRECTED",
    "J.P. MORGAN SELF-DIRECTED",
    "CHASE YOU INVEST",
    # A firm's own brand name for its brokerage account.
    "FIDELITY INVESTMENTS",
    "FIDELITY BROKERAGE",
    "FIDELITY ACCOUNT",
    # Crypto, which is an investment account by another name.
    "COINBASE",
    "KRAKEN",
    "GEMINI",
    "CRYPTO.COM",
    "BINANCE",
    "BITSTAMP",
)

# Firms whose name is also an ordinary word, a surname or another business, so
# the name alone is not enough.
INVESTING_PLACES_NEEDING_CONTEXT = ("FIDELITY", "STASH", "MERRILL", "ACORNS", "GEMINI", "PUBLIC")

# A firm's own name for its investing product, which settles an ambiguous name.
FIRM_PRODUCT_PHRASES = (
    "FIDELITY ACCOUNT",
    "FIDELITY BROKERAGE",
    "FIDELITY INVESTMENTS",
    "STASH INVEST",
    "ACORNS INVEST",
    "MERRILL EDGE",
    "MERRILL LYNCH",
    "GEMINI TRUST",
    "PUBLIC INVEST",
    "PUBLIC.COM",
)

# Words that mean an account rather than a shop.
_INVESTING_ACCOUNT_WORDS = re.compile(
    r"\b(BROKERAGE|INVESTMENT|INVESTMENTS|INVESTING|IRA|ROTH|401K|401\(K\)|403B|BROKER|SELF-DIRECTED|MUTUAL FUND|ETF)\b"
)

# The words a contribution reads with: money into an account.
_TRANSFER_READING = re.compile(
    r"\b(TRANSFER|XFER|CONTRIBUTION|CONTRIB|DEPOSIT|BUY|PURCHASE|ACH|AUTOMATIC|AUTO|ONLINE|RECURRING|FUNDING|INVEST|MONEYLINK|DIRECT)\b"
)

# Selling, redeeming or collecting a dividend is money coming back out of the
# account. "Withdrawal" is deliberately absent: a bank writes "Withdrawal to
# ROBINHOOD" for a contribution, and the direction is the caller's to decide.
_COMING_BACK = re.compile(r"\b(SELL|SALE|REDEMPTION|DIVIDEND|INTEREST PAID|PROCEEDS)\b")

# A broker's fee is a cost, not money invested.
_BROKER_FEE = re.compile(r"\b(FEE|FEES|COMMISSION)\b")

# Other businesses an ambiguous firm's name also belongs to.
_OTHER_BUSINESS = re.compile(
    r"\b(INSURANCE|PREMIUM|HOTEL|MOTEL|INN|CAFE|COFFEE|RESTAURANT|DINER|TITLE|ESCROW|LIFE|ANNUITY)\b"
)

# A card purchase at a payment app, which is spending however the app is named.
_CARD_PURCHASE = re.compile(
    r"\b(DEBIT CARD PURCHASE|POS PURCHASE|CARD PURCHASE|PURCHASE AUTHORIZED)\b"
)


def _upper(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).upper().strip()


def _pattern_for(name: str) -> re.Pattern[str]:
    # Alphanumerics either side are what make a match a different word, so
    # "STASH" does not match "STASHHOUSE".
    return re.compile(rf"(?<![A-Z0-9]){re.escape(name)}(?![A-Z0-9])")


_PLACE_PATTERNS = tuple((name, _pattern_for(name)) for name in INVESTING_PLACES)
_CONTEXT_PATTERNS = tuple(
    (name, _pattern_for(name)) for name in INVESTING_PLACES_NEEDING_CONTEXT
)


def _first_place(text: str) -> str:
    for name, pattern in _PLACE_PATTERNS:
        if pattern.search(text):
            return name
    return ""


def _ambiguous_place(text: str) -> str:
    """The ambiguous firm a line names, or "". Only asked when no place matched."""
    for name, pattern in _CONTEXT_PATTERNS:
        if pattern.search(text):
            return name
    return ""


def _has_firm_product(text: str) -> bool:
    return any(phrase in text for phrase in FIRM_PRODUCT_PHRASES)


def names_investment_account(description) -> bool:
    """True when a description names a place to invest, whatever the direction."""
    text = _upper(description)
    if not text:
        return False
    if _first_place(text):
        return True
    if _has_firm_product(text):
        return True
    if _ambiguous_place(text):
        return True
    return bool(_INVESTING_ACCOUNT_WORDS.search(text))


def looks_like_investment(description, *, direction: str = "") -> bool:
    """True when a description names a brokerage and does not read as money out.

    Direction is the caller's job: a caller with the bank's Type column should
    pass ``direction`` so a line worded "Withdrawal to ROBINHOOD" is read as the
    contribution it is. Without one, the description's own words have to carry
    the reading, which is the narrower, safer answer.
    """
    text = _upper(description)
    if not text:
        return False
    # Money arriving is a withdrawal from the account, whatever it is called.
    if direction == "in":
        return False
    # A card purchase at a payment app is spending, not an investment.
    if _CARD_PURCHASE.search(text):
        return False
    if _COMING_BACK.search(text) or _BROKER_FEE.search(text):
        return False

    if not names_investment_account(text):
        return False

    place = _first_place(text)
    product = _has_firm_product(text)
    ambiguous = not place and not product
    if ambiguous:
        if _OTHER_BUSINESS.search(text):
            return False
        # The caller's direction already said the money left the account, and the
        # line names the firm, so a plain "Withdrawal to Fidelity" is enough.
        if direction == "out":
            return True
        return bool(_TRANSFER_READING.search(text))
    # An account word with no firm named has to read like money into the
    # account, unless the caller has already said the money left.
    if not place and not product and not _ambiguous_place(text):
        return direction == "out" or bool(_TRANSFER_READING.search(text))
    return True


def _title_case(value: str) -> str:
    # Title case: the first letter of each word up, the rest down. Done by hand
    # rather than with str.title(), which would also capitalise after an
    # apostrophe or a dot.
    text = re.sub(
        r"(^|[^A-Za-z])([a-z])",
        lambda m: m.group(1) + m.group(2).upper(),
        value.lower(),
    )
    # Initials, acronyms and brands rather than words. These are matched
    # case-insensitively because a capital letter straight after a digit — the
    # "Td" in "TD Ameritrade" — has no word boundary for a lowercase pattern.
    text = re.sub(r"(?<![A-Za-z])(e|m1|td|jp|ibkr)(?![A-Za-z])", lambda m: m.group(0).upper(), text, flags=re.IGNORECASE)
    text = re.sub(r"(?<![A-Za-z])sofi(?![A-Za-z])", "SoFi", text, flags=re.IGNORECASE)
    text = re.sub(r"(?<![A-Za-z])t\. rowe(?![A-Za-z])", "T. Rowe", text, flags=re.IGNORECASE)
    text = re.sub(r"(?<![A-Za-z])crypto\.com(?![A-Za-z])", "Crypto.com", text, flags=re.IGNORECASE)
    text = re.sub(r"(?<![A-Za-z])public\.com(?![A-Za-z])", "Public.com", text, flags=re.IGNORECASE)
    return text


def investment_name(description) -> str:
    """The brokerage a description names, for a caption, or ""."""
    text = _upper(description)
    place = _first_place(text)
    if place:
        return _title_case(place)
    for phrase in FIRM_PRODUCT_PHRASES:
        if phrase in text:
            return _title_case(phrase)
    ambiguous = _ambiguous_place(text)
    if ambiguous:
        return _title_case(ambiguous)
    return ""
