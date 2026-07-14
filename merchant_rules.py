#!/usr/bin/env python3
"""Refine bank categories using merchant description rules."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

RULES_PATH = Path(__file__).resolve().parent / "merchant_rules.json"


def normalize_description(description: str) -> str:
    """Uppercase, collapse whitespace — enough for substring merchant rules."""
    text = (description or "").upper()
    text = re.sub(r"\s+", " ", text).strip()
    return text


@lru_cache(maxsize=1)
def load_rules(path: str | None = None) -> list[tuple[str, str]]:
    """Return ordered (pattern, category) pairs."""
    rules_file = Path(path) if path else RULES_PATH
    with rules_file.open(encoding="utf-8") as f:
        payload = json.load(f)
    out: list[tuple[str, str]] = []
    for item in payload.get("rules", []):
        pattern = (item.get("pattern") or "").strip().upper()
        category = (item.get("category") or "").strip()
        if pattern and category:
            out.append((pattern, category))
    return out


def match_merchant_rule(
    description: str,
    rules: list[tuple[str, str]] | None = None,
) -> str | None:
    """Return refined category if a rule matches, else None."""
    if rules is None:
        rules = load_rules()
    text = normalize_description(description)
    for pattern, category in rules:
        if pattern in text:
            return category
    return None


def refine_category(
    description: str,
    bank_category: str,
    *,
    normalize_bank,
    rules: list[tuple[str, str]] | None = None,
    use_rules: bool = True,
) -> str:
    """Merchant rule override, else normalized bank category.

    ``normalize_bank`` is a callable(str) -> str (from plot_categories).
    """
    if use_rules:
        hit = match_merchant_rule(description, rules=rules)
        if hit:
            return hit
    return normalize_bank(bank_category)


def reload_rules() -> None:
    """Clear cached rules (after editing the JSON)."""
    load_rules.cache_clear()
