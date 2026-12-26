"""Typed decoding for Soroban contract event history."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stellar_sdk import xdr

from . import scval as sv


@dataclass(frozen=True)
class EscrowEvent:
    """Decoded contract event; unknown topics and payloads are retained."""

    type: str
    ledger: int
    cursor: str
    transaction_hash: str
    data: Any
    escrow_id: int | None = None
    fields: dict[str, Any] = field(default_factory=dict)
    topics: tuple[Any, ...] = ()
    event_name: str | None = None


@dataclass(frozen=True)
class EventPage:
    """One page of events and the opaque cursor for the next page."""

    events: tuple[EscrowEvent, ...]
    next_cursor: str


def _value(event: Any, name: str, fallback: str | None = None) -> Any:
    if isinstance(event, dict):
        return event.get(name, event.get(fallback) if fallback else None)
    result = getattr(event, name, None)
    return result if result is not None else (getattr(event, fallback, None) if fallback else None)


def _native_xdr(encoded: str) -> Any:
    return sv.to_native(xdr.SCVal.from_xdr(encoded))


def _integer(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _address(value: Any) -> str | None:
    return value if isinstance(value, str) and len(value) == 56 and value[0] in "GC" else None


def decode_event(event: Any) -> EscrowEvent:
    """Decode one Stellar RPC EventInfo while preserving unknown topics/data."""
    topic_xdr = _value(event, "topic", "topic_xdr") or []
    topics = tuple(_native_xdr(item) for item in topic_xdr)
    encoded_data = _value(event, "value", "value_xdr")
    data = _native_xdr(encoded_data) if encoded_data else None
    name = topics[0] if topics and isinstance(topics[0], str) else None
    escrow_id = next((value for value in topics if _integer(value) is not None), None)
    ledger = int(_value(event, "ledger") or 0)
    cursor = str(_value(event, "id") or "")
    tx_hash = str(_value(event, "transaction_hash", "tx_hash") or "")

    # The contract publishes lifecycle snapshots as ("ESCROW", action, id).
    # Recurring-schedule events also use "created"/"funded" in their topics,
    # so never read those as lifecycle events.
    lifecycle = (
        None
        if name == "schedule"
        else next(
            (
                value
                for value in topics
                if isinstance(value, str)
                and value in {"created", "released", "refunded", "cancelled"}
            ),
            None,
        )
    )
    if lifecycle is not None and escrow_id is not None:
        # Lifecycle payloads remain native, matching the TypeScript SDK.
        return EscrowEvent(
            lifecycle, ledger, cursor, tx_hash, data, escrow_id, {}, topics, lifecycle
        )

    sequence = data if isinstance(data, list) else []
    mapping = data if isinstance(data, dict) else {}
    fields: dict[str, Any] = {}
    if name == "top_up":
        fields = {
            "amount": _integer(sequence[0]) if len(sequence) > 0 else None,
            "new_amount": _integer(sequence[1]) if len(sequence) > 1 else None,
        }
    elif name == "accepted":
        fields = {
            "payee": _address(sequence[0]) if len(sequence) > 0 else None,
            "accepted_at": _integer(sequence[1]) if len(sequence) > 1 else None,
        }
    elif name == "rotate":
        fields = {
            "old_releaser": _address(sequence[0]) if len(sequence) > 0 else None,
            "new_releaser": _address(sequence[1]) if len(sequence) > 1 else None,
        }
    elif name == "pay_xfer":
        fields = {
            "old_payee": _address(sequence[0]) if len(sequence) > 0 else None,
            "new_payee": _address(sequence[1]) if len(sequence) > 1 else None,
        }
    elif name == "contrib":
        fields = {
            "contributor": _address(sequence[0]) if len(sequence) > 0 else None,
            "amount": _integer(sequence[1]) if len(sequence) > 1 else None,
            "funded": _integer(sequence[2]) if len(sequence) > 2 else None,
        }
    elif name == "claimed":
        fields = {
            "contributor": _address(sequence[0]) if len(sequence) > 0 else None,
            "amount": _integer(sequence[1]) if len(sequence) > 1 else None,
        }
    elif name == "settled":
        fields = {
            "payee_amount": _integer(sequence[0]) if len(sequence) > 0 else None,
            "payer_amount": _integer(sequence[1]) if len(sequence) > 1 else None,
        }
    elif name == "payee_refunded":
        fields = {
            "payer": _address(topics[2]) if len(topics) > 2 else None,
            "payee": _address(topics[3]) if len(topics) > 3 else None,
            "amount": _integer(mapping.get("amount")),
        }
    elif name == "refund_deadline_extended":
        fields = {
            "old_deadline": _integer(mapping.get("old_deadline")),
            "new_deadline": _integer(mapping.get("new_deadline")),
        }
    elif name in {"paused", "unpaused"}:
        fields = {"admin": _address(topics[1]) if len(topics) > 1 else None}
        escrow_id = None

    names = {
        "top_up": "topUp",
        "accepted": "accepted",
        "rotate": "rotated",
        "pay_xfer": "payeeTransferred",
        "contrib": "contributed",
        "claimed": "claimed",
        "settled": "settled",
        "payee_refunded": "payeeRefunded",
        "refund_deadline_extended": "refundDeadlineExtended",
        "paused": "paused",
        "unpaused": "unpaused",
    }
    required = {
        "topUp": ("amount", "new_amount"),
        "accepted": ("payee", "accepted_at"),
        "rotated": ("old_releaser", "new_releaser"),
        "payeeTransferred": ("old_payee", "new_payee"),
        "contributed": ("contributor", "amount", "funded"),
        "claimed": ("contributor", "amount"),
        "settled": ("payee_amount", "payer_amount"),
        "payeeRefunded": ("payer", "payee", "amount"),
        "refundDeadlineExtended": ("old_deadline", "new_deadline"),
        "paused": ("admin",),
        "unpaused": ("admin",),
    }
    event_type = names.get(name or "")
    if event_type and (escrow_id is not None or event_type in {"paused", "unpaused"}):
        if all(fields.get(key) is not None for key in required[event_type]):
            return EscrowEvent(
                event_type, ledger, cursor, tx_hash, data, escrow_id, fields, topics, name
            )

    return EscrowEvent("unknown", ledger, cursor, tx_hash, data, escrow_id, fields, topics, name)


__all__ = ["EscrowEvent", "EventPage", "decode_event"]
