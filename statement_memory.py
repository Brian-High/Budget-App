#!/usr/bin/env python3
"""Remember uploaded statement CSVs in this browser only.

A folder path cannot be reopened from a website, and a cookie would be sent
to the server with later requests. The bytes stay in the browser's IndexedDB
for this site. They are not written to server disk. Forget deletes the copy.
"""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import streamlit as st
import streamlit.components.v1 as components

from import_mapping import TARGET_FIELDS, FileMapping

_COMPONENT_DIR = Path(__file__).resolve().parent / "components" / "statement_memory"
_COMPONENT = components.declare_component(
    "statement_memory",
    path=str(_COMPONENT_DIR),
)

MAX_FILES = 50
MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_TOTAL_BYTES = 20 * 1024 * 1024
MAX_NAME = 180

TOO_BIG = (
    "These files are too large to keep in this browser. "
    "They still work for this visit."
)
BAD_SAVE = "Couldn't keep a copy in this browser. They still work for this visit."
BAD_LOAD = "Saved statements in this browser didn't look right, so they were removed."
UNSUPPORTED = (
    "This browser couldn't keep a private copy. Upload again next visit."
)
FORGET_FAILED = "Couldn't remove the saved copy in this browser."

_STATUSES = {
    "empty",
    "loaded",
    "saved",
    "forgotten",
    "error",
    "unsupported",
    "rejected",
}


def _get(state: Any, key: str, default: Any = None) -> Any:
    if key in state:
        return state[key]
    return default


def _drop(state: Any, key: str) -> None:
    if key in state:
        del state[key]


def _safe_csv_name(name: object) -> bool:
    if not isinstance(name, str):
        return False
    if name != name.strip():
        return False
    if not 5 <= len(name) <= MAX_NAME:
        return False
    if not name.lower().endswith(".csv"):
        return False
    if "/" in name or "\\" in name or name in {".", ".."}:
        return False
    return all(ord(char) >= 32 for char in name)


def _revision(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if value < 0 or value > 1_000_000_000:
        return None
    return value


def _clean_map(payload: object) -> dict[str, Any] | None:
    if not isinstance(payload, dict):
        return None
    mode = payload.get("amount_mode")
    if mode not in {"single", "debit_credit"}:
        return None
    card = payload.get("card")
    if not isinstance(card, str):
        return None
    card = card.strip()
    if not card or len(card) > 80 or any(ord(char) < 32 for char in card):
        return None
    columns = payload.get("columns")
    if not isinstance(columns, dict):
        return None
    clean_columns: dict[str, str | None] = {}
    for key in TARGET_FIELDS:
        value = columns.get(key)
        if value is None:
            clean_columns[key] = None
            continue
        if (
            isinstance(value, str)
            and 0 < len(value) <= 200
            and all(ord(char) >= 32 for char in value)
        ):
            clean_columns[key] = value
            continue
        return None
    return {
        "card": card,
        "amount_mode": mode,
        "columns": clean_columns,
        "spend_only": bool(payload.get("spend_only", True)),
        "enabled": True,
        "fingerprint": "",
        "invert_amount": bool(payload.get("invert_amount", False)),
    }


def encode_files(records: object) -> list[dict[str, str]]:
    """Turn session file records into a JSON-safe list, or raise ValueError."""
    if not isinstance(records, list) or not records or len(records) > MAX_FILES:
        too_many = isinstance(records, list) and len(records) > MAX_FILES
        raise ValueError(TOO_BIG if too_many else BAD_SAVE)
    encoded: list[dict[str, str]] = []
    seen: set[str] = set()
    total = 0
    for record in records:
        if not isinstance(record, dict):
            raise ValueError(BAD_SAVE)
        name = record.get("name")
        data = record.get("data")
        if not _safe_csv_name(name) or name in seen:
            raise ValueError(BAD_SAVE)
        if not isinstance(data, (bytes, bytearray)):
            raise ValueError(BAD_SAVE)
        size = len(data)
        if size > MAX_FILE_BYTES or total + size > MAX_TOTAL_BYTES:
            raise ValueError(TOO_BIG)
        total += size
        seen.add(name)
        encoded.append(
            {"name": name, "b64": base64.b64encode(bytes(data)).decode("ascii")}
        )
    return encoded


def encode_maps(maps: object, names: set[str]) -> dict[str, Any]:
    if not isinstance(maps, dict):
        return {}
    encoded: dict[str, Any] = {}
    for name, mapping in maps.items():
        if name not in names:
            continue
        payload = mapping.to_dict() if hasattr(mapping, "to_dict") else mapping
        cleaned = _clean_map(payload)
        if cleaned is not None:
            encoded[name] = cleaned
    return encoded


def decode_stored_files(raw: object) -> list[dict[str, Any]]:
    """Validate a bundle loaded from the browser. Raises ValueError if it is unfit."""
    if not isinstance(raw, list) or not raw or len(raw) > MAX_FILES:
        raise ValueError(BAD_LOAD)
    decoded: list[dict[str, Any]] = []
    seen: set[str] = set()
    total = 0
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError(BAD_LOAD)
        name = item.get("name")
        blob = item.get("b64")
        if not _safe_csv_name(name) or name in seen or not isinstance(blob, str):
            raise ValueError(BAD_LOAD)
        try:
            data = base64.b64decode(blob, validate=True)
        except Exception as exc:
            raise ValueError(BAD_LOAD) from exc
        size = len(data)
        if size > MAX_FILE_BYTES or total + size > MAX_TOTAL_BYTES:
            raise ValueError(BAD_LOAD)
        total += size
        seen.add(name)
        decoded.append({"name": name, "data": data})
    return decoded


def decode_stored_maps(raw: object, names: set[str]) -> dict[str, FileMapping]:
    if not isinstance(raw, dict):
        return {}
    decoded: dict[str, FileMapping] = {}
    for name, payload in raw.items():
        if name not in names:
            continue
        cleaned = _clean_map(payload)
        if cleaned is None:
            continue
        decoded[name] = FileMapping.from_dict(cleaned)
    return decoded


def bump_memory_revision(state: Any) -> None:
    current = _revision(_get(state, "memory_revision"))
    state["memory_revision"] = 0 if current is None else current + 1


def memory_command(state: Any) -> str:
    """What the browser should do on this run: load, save, forget, or idle."""
    if _get(state, "forget_memory"):
        return "forget"
    files = _get(state, "statement_files") or []
    if not files and not _get(state, "memory_checked"):
        return "load"
    if files and (
        "memory_revision_saved" not in state
        or _get(state, "memory_revision") != _get(state, "memory_revision_saved")
    ):
        return "save"
    return "idle"


def apply_memory_result(state: Any, result: object) -> str:
    """Apply one browser reply. Returns ``rerun`` when Forget still has to be sent."""
    if not isinstance(result, dict):
        return "ok"
    status = result.get("status")
    if status not in _STATUSES:
        return "ok"
    command = memory_command(state)

    if status == "empty" and command == "load":
        state["memory_checked"] = True
        return "ok"

    if status == "rejected" and command == "load":
        state["memory_checked"] = True
        state["memory_error"] = BAD_LOAD
        return "ok"

    if status in {"error", "unsupported"} and command == "load":
        state["memory_checked"] = True
        state["memory_error"] = UNSUPPORTED
        return "ok"

    if status == "loaded" and command == "load":
        try:
            files = decode_stored_files(result.get("files"))
        except ValueError:
            state["forget_memory"] = True
            state["memory_checked"] = True
            state["memory_error"] = BAD_LOAD
            return "rerun"
        names = {item["name"] for item in files}
        state["statement_files"] = files
        state["manual_maps"] = decode_stored_maps(result.get("maps"), names)
        revision = _revision(result.get("revision"))
        if revision is None:
            revision = 0
        state["memory_revision"] = revision
        state["memory_revision_saved"] = revision
        state["memory_checked"] = True
        state["open_category"] = True
        _drop(state, "memory_error")
        return "ok"

    if status == "saved" and command == "save":
        revision = _revision(result.get("revision"))
        if revision is not None and revision == _get(state, "memory_revision"):
            state["memory_revision_saved"] = revision
            _drop(state, "memory_error")
        return "ok"

    if status == "error" and command == "save":
        state["memory_error"] = BAD_SAVE
        state["memory_revision_saved"] = _get(state, "memory_revision")
        return "ok"

    if status == "forgotten" and command == "forget":
        state["forget_memory"] = False
        state["memory_checked"] = True
        if _get(state, "statement_files"):
            _drop(state, "memory_revision_saved")
        else:
            state["memory_revision_saved"] = _get(state, "memory_revision")
        _drop(state, "memory_error")
        return "ok"

    if status == "error" and command == "forget":
        state["forget_memory"] = False
        state["memory_checked"] = True
        state["memory_error"] = FORGET_FAILED
        return "ok"

    return "ok"


def sync_statement_memory() -> None:
    """Ask this browser to load, save, or forget the statement copy."""
    state = st.session_state
    command = memory_command(state)
    revision = _revision(_get(state, "memory_revision"))
    if revision is None:
        revision = 0
    files_arg: list[dict[str, str]] = []
    maps_arg: dict[str, Any] = {}
    if command == "save":
        try:
            files_arg = encode_files(_get(state, "statement_files") or [])
            maps_arg = encode_maps(
                _get(state, "manual_maps") or {},
                {item["name"] for item in files_arg},
            )
        except ValueError as exc:
            state["memory_error"] = str(exc)
            state["memory_revision_saved"] = revision
            command = "idle"
    result = _COMPONENT(
        command=command,
        revision=revision,
        files=files_arg,
        maps=maps_arg,
        height=0,
        default=None,
        key="statement_memory",
        tab_index=-1,
    )
    if apply_memory_result(state, result) == "rerun":
        st.rerun()
