from __future__ import annotations

from types import SimpleNamespace

import pytest
from stellar_sdk import scval

from docforum_escrow import EscrowClient
from docforum_escrow.events import decode_event

from .conftest import CONTRACT_ID, FakeServer


def rpc_event(name: str, topics: list, data, *, ledger: int = 42):
    return SimpleNamespace(
        topic=[value.to_xdr() for value in topics],
        value=data.to_xdr(),
        ledger=ledger,
        event_type="contract",
        contract_id=CONTRACT_ID,
        id=f"ledger-{ledger}:tx-0:event-0",
        transaction_hash="ab" * 32,
    )


def test_decodes_typed_top_up_event() -> None:
    event = rpc_event(
        "top_up",
        [scval.to_symbol("top_up"), scval.to_uint64(7)],
        scval.to_vec([scval.to_int128(200), scval.to_int128(500)]),
    )
    decoded = decode_event(event)
    assert decoded.type == "topUp"
    assert decoded.escrow_id == 7
    assert decoded.fields == {"amount": 200, "new_amount": 500}
    assert decoded.transaction_hash == "ab" * 32


def test_unknown_topics_are_preserved() -> None:
    event = rpc_event(
        "future_event",
        [scval.to_symbol("future_event"), scval.to_uint64(9)],
        scval.to_string("future payload"),
    )
    decoded = decode_event(event)
    assert decoded.type == "unknown"
    assert decoded.event_name == "future_event"
    assert decoded.escrow_id == 9
    assert decoded.data == "future payload"
    assert len(decoded.topics) == 2


def test_get_events_scopes_rpc_and_filters_locally() -> None:
    server = FakeServer()
    matching = rpc_event(
        "top_up",
        [scval.to_symbol("top_up"), scval.to_uint64(7)],
        scval.to_vec([scval.to_int128(2), scval.to_int128(5)]),
    )
    other = rpc_event(
        "top_up",
        [scval.to_symbol("top_up"), scval.to_uint64(8)],
        scval.to_vec([scval.to_int128(3), scval.to_int128(6)]),
        ledger=43,
    )
    server.events_response = SimpleNamespace(events=[matching, other], cursor="opaque-next")
    page = EscrowClient(CONTRACT_ID, server=server).get_events(
        start_ledger=42,
        escrow_id=7,
        limit=20,
    )
    assert len(page.events) == 1
    assert page.events[0].escrow_id == 7
    assert page.next_cursor == "opaque-next"
    call = next(args for kind, args in server.calls if kind == "get_events")
    assert call["start_ledger"] == 42
    assert call["cursor"] is None
    assert call["filters"][0].contract_ids == [CONTRACT_ID]
    assert call["limit"] == 20


def test_get_events_requires_one_pagination_position() -> None:
    client = EscrowClient(CONTRACT_ID, server=FakeServer())
    with pytest.raises(ValueError, match="exactly one"):
        client.get_events()
    with pytest.raises(ValueError, match="exactly one"):
        client.get_events(start_ledger=1, cursor="x")


def test_iter_events_follows_cursors() -> None:
    server = FakeServer()

    def event_for(escrow_id: int, ledger: int):
        return rpc_event(
            "top_up",
            [scval.to_symbol("top_up"), scval.to_uint64(escrow_id)],
            scval.to_vec([scval.to_int128(2), scval.to_int128(5)]),
            ledger=ledger,
        )

    responses = [
        SimpleNamespace(events=[event_for(7, 42)], cursor="cursor-1"),
        SimpleNamespace(events=[event_for(8, 43)], cursor="cursor-2"),
        SimpleNamespace(events=[], cursor="cursor-2"),
    ]
    server.get_events = lambda **kwargs: responses.pop(0)
    events = list(EscrowClient(CONTRACT_ID, server=server).iter_events(start_ledger=42))
    assert [event.escrow_id for event in events] == [7, 8]


def test_created_lifecycle_fixture_matches_typescript_sdk() -> None:
    raw = SimpleNamespace(
        topic=["AAAADwAAAAdjcmVhdGVkAA==", "AAAABQAAAAAAAAAH"],
        value="AAAACQAAAAAAAAAAAAAAAAAAAPo=",
        ledger=42,
        id="ledger-42:tx-0:event-0",
        transaction_hash="a" * 64,
        event_type="contract",
        contract_id=CONTRACT_ID,
    )
    decoded = decode_event(raw)
    assert decoded.type == "created"
    assert decoded.escrow_id == 7
    assert decoded.data == 250


def test_decodes_contract_lifecycle_topic_shape() -> None:
    raw = rpc_event(
        "created",
        [
            scval.to_symbol("ESCROW"),
            scval.to_symbol("created"),
            scval.to_uint64(7),
        ],
        scval.to_uint32(250),
    )
    decoded = decode_event(raw)
    assert decoded.type == "created"
    assert decoded.escrow_id == 7
    assert decoded.data == 250


def test_schedule_created_event_is_not_an_escrow_lifecycle_event() -> None:
    raw = rpc_event(
        "schedule_created",
        [
            scval.to_symbol("schedule"),
            scval.to_symbol("created"),
            scval.to_uint64(4),
        ],
        scval.to_vec([scval.to_int128(1)]),
    )
    decoded = decode_event(raw)
    assert decoded.type == "unknown"
    assert decoded.event_name == "schedule"
    assert decoded.escrow_id == 4


@pytest.mark.parametrize(
    (
        "name",
        "topics",
        "value",
        "expected_type",
        "expected_id",
        "expected_fields",
    ),
    [
        (
            "top_up",
            ["AAAADwAAAAZ0b3BfdXAAAA==", "AAAABQAAAAAAAAAA"],
            "AAAAEAAAAAEAAAACAAAACgAAAAAAAAAAAAAAAAAAAMgAAAAKAAAAAAAAAAAAAAAAAAAB9A==",
            "topUp",
            0,
            {"amount": 200, "new_amount": 500},
        ),
        (
            "contrib",
            ["AAAADwAAAAdjb250cmliAA==", "AAAABQAAAAAAAAAA"],
            (
                "AAAAEAAAAAEAAAADAAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAAoAAAAAAAA"
                "AAAAAAAAAAAAeAAAACgAAAAAAAAAAAAAAAAAAAB4="
            ),
            "contributed",
            0,
            {
                "contributor": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
                "amount": 30,
                "funded": 30,
            },
        ),
        (
            "claimed",
            ["AAAADwAAAAdjbGFpbWVkAA==", "AAAABQAAAAAAAAAA"],
            "AAAAEAAAAAEAAAACAAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAAoAAAAAAAA"
            "AAAAAAAAAAAAe",
            "claimed",
            0,
            {
                "contributor": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
                "amount": 30,
            },
        ),
        (
            "accepted",
            ["AAAADwAAAAhhY2NlcHRlZA==", "AAAABQAAAAAAAAAD"],
            "AAAAEAAAAAEAAAACAAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAAUAAAA"
            "AZVPxAA==",
            "accepted",
            3,
            {
                "payee": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
                "accepted_at": 1700000000,
            },
        ),
        (
            "rotate",
            ["AAAADwAAAAZyb3RhdGUAAA==", "AAAABQAAAAAAAAAD"],
            "AAAAEAAAAAEAAAACAAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAABIAAAAB"
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM=",
            "rotated",
            3,
            {
                "old_releaser": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
                "new_releaser": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHK3M",
            },
        ),
        (
            "pay_xfer",
            ["AAAADwAAAAhwYXlfeGZlcg==", "AAAABQAAAAAAAAAD"],
            "AAAAEAAAAAEAAAACAAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAABIAAAAB"
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM=",
            "payeeTransferred",
            3,
            {
                "old_payee": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
                "new_payee": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHK3M",
            },
        ),
        (
            "settled",
            ["AAAADwAAAAdzZXR0bGVkAA==", "AAAABQAAAAAAAAAD"],
            "AAAAEAAAAAEAAAACAAAACgAAAAAAAAAAAAAAAAAAADwAAAAKAAAAAAAAAAAAAAAAAAAAKA==",
            "settled",
            3,
            {"payee_amount": 60, "payer_amount": 40},
        ),
        (
            "payee_refunded",
            [
                "AAAADwAAAA5wYXllZV9yZWZ1bmRlZAAA",
                "AAAABQAAAAAAAAAD",
                "AAAAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAI=",
                "AAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACA==",
            ],
            "AAAAEQAAAAEAAAABAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAAAABk",
            "payeeRefunded",
            3,
            {
                "payer": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF",
                "payee": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
                "amount": 100,
            },
        ),
        (
            "refund_deadline_extended",
            ["AAAADwAAABhyZWZ1bmRfZGVhZGxpbmVfZXh0ZW5kZWQ=", "AAAABQAAAAAAAAAD"],
            (
                "AAAAEQAAAAEAAAACAAAADwAAAAxuZXdfZGVhZGxpbmUAAAAFAAAAAAAAB9AAAAAPAAAADG9sZF9k"
                "ZWFkbGluZQAAAAUAAAAAAAAD6A=="
            ),
            "refundDeadlineExtended",
            3,
            {"old_deadline": 1000, "new_deadline": 2000},
        ),
        (
            "paused",
            [
                "AAAADwAAAAZwYXVzZWQAAA==",
                "AAAAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAI=",
            ],
            "AAAAEQAAAAEAAAAA",
            "paused",
            None,
            {"admin": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF"},
        ),
        (
            "unpaused",
            [
                "AAAADwAAAAh1bnBhdXNlZA==",
                "AAAAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAI=",
            ],
            "AAAAEQAAAAEAAAAA",
            "unpaused",
            None,
            {"admin": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF"},
        ),
    ],
)
def test_matches_typescript_non_lifecycle_event_fixtures(
    name: str,
    topics: list[str],
    value: str,
    expected_type: str,
    expected_id: int | None,
    expected_fields: dict,
) -> None:
    raw = SimpleNamespace(
        topic=topics,
        value=value,
        ledger=50,
        id=f"ledger-50:tx-0:{name}",
        transaction_hash="a" * 64,
        event_type="contract",
        contract_id=CONTRACT_ID,
    )
    decoded = decode_event(raw)
    assert decoded.type == expected_type
    assert decoded.escrow_id == expected_id
    assert decoded.fields == expected_fields
