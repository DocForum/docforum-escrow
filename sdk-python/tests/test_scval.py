from __future__ import annotations

import pytest
from stellar_sdk import Keypair, scval

from docforum_escrow import scval as sv
from docforum_escrow.errors import InvalidArgumentError, InvalidVestingScheduleError
from docforum_escrow.types import EscrowStatus, PayeeShare, VestingInfo, VestingSchedule

from .conftest import TOKEN_ID


@pytest.mark.parametrize("value", [0, 1, -1, 2**64, -(2**64), 2**127 - 1, -(2**127)])
def test_i128_round_trips_at_the_boundaries(value: int) -> None:
    assert scval.from_int128(sv.i128("amount", value)) == value


@pytest.mark.parametrize("value", [2**127, -(2**127) - 1])
def test_i128_rejects_out_of_range(value: int) -> None:
    with pytest.raises(InvalidArgumentError, match="i128"):
        sv.i128("amount", value)


@pytest.mark.parametrize("value", [1.0, "10", True, None])
def test_i128_rejects_non_ints(value: object) -> None:
    with pytest.raises(InvalidArgumentError):
        sv.i128("amount", value)


@pytest.mark.parametrize("value", [0, -5])
def test_amount_must_be_positive(value: int) -> None:
    with pytest.raises(InvalidArgumentError, match="greater than zero"):
        sv.positive_i128("amount", value)


def test_u64_and_u32_ranges() -> None:
    assert scval.from_uint64(sv.u64("id", 2**64 - 1)) == 2**64 - 1
    with pytest.raises(InvalidArgumentError):
        sv.u64("id", -1)
    with pytest.raises(InvalidArgumentError):
        sv.u64("id", 2**64)
    with pytest.raises(InvalidArgumentError):
        sv.u32("fee_bps", 2**32)


def test_u64_vec_encodes_and_validates() -> None:
    encoded = sv.u64_vec("ids", [0, 1, 2**64 - 1])
    assert [scval.from_uint64(item) for item in encoded.vec.sc_vec] == [0, 1, 2**64 - 1]
    assert sv.u64_vec("ids", []).vec.sc_vec == []
    for bad in ("123", b"123", 42, [-1], [True], [2**64]):
        with pytest.raises(InvalidArgumentError):
            sv.u64_vec("ids", bad)  # type: ignore[arg-type]


def test_addresses() -> None:
    account = Keypair.random().public_key
    assert scval.from_address(sv.address("payee", account)).address == account
    assert scval.from_address(sv.address("token", TOKEN_ID)).address == TOKEN_ID
    for bad in ("GBAD", "", 7):
        with pytest.raises(InvalidArgumentError):
            sv.address("payee", bad)


def test_condition_ref_byte_limit() -> None:
    assert scval.from_string(sv.condition_ref("a" * 64)) == b"a" * 64
    with pytest.raises(InvalidArgumentError, match="64 bytes"):
        sv.condition_ref("a" * 65)
    # 22 three-byte characters are 66 bytes even though len() is 22.
    with pytest.raises(InvalidArgumentError):
        sv.condition_ref("\u20ac" * 22)


def test_option_encodes_none_as_void() -> None:
    assert sv.option(None, lambda v: sv.u64("x", v)) == scval.to_void()
    assert scval.from_uint64(sv.option(5, lambda v: sv.u64("x", v))) == 5


def test_decode_status() -> None:
    assert sv.decode_status(scval.to_vec([scval.to_symbol("Released")])) is EscrowStatus.RELEASED
    with pytest.raises(ValueError):
        sv.decode_status(scval.to_vec([scval.to_symbol("Bogus")]))


def _escrow_map(**overrides: object) -> dict:
    payer, payee, releaser = (Keypair.random().public_key for _ in range(3))
    fields = {
        "payer": scval.to_address(payer),
        "payee": scval.to_address(payee),
        "token": scval.to_address(TOKEN_ID),
        "amount": scval.to_int128(2**100),
        "condition_ref": scval.to_string("order-42"),
        "status": scval.to_vec([scval.to_symbol("Funded")]),
        "releasers": scval.to_vec([scval.to_address(releaser)]),
        "threshold": scval.to_uint32(1),
        "refund_after": scval.to_uint64(1_900_000_000),
        "payees": scval.to_vec(
            [
                scval.to_map(
                    {
                        scval.to_symbol("payee"): scval.to_address(payee),
                        scval.to_symbol("basis_points"): scval.to_uint32(10_000),
                    }
                )
            ]
        ),
        "notify_payee": scval.to_bool(False),
        "requires_acceptance": scval.to_bool(False),
        "accepted_at": scval.to_void(),
        "refund_to": scval.to_address(payer),
        "release_not_before": scval.to_void(),
        "fee_recipient": scval.to_void(),
        "fee_bps": scval.to_void(),
    }
    fields.update(overrides)
    return {"fields": fields, "payer": payer, "payee": payee, "releaser": releaser}


def test_decode_escrow() -> None:
    built = _escrow_map(future_field=scval.to_uint32(7))
    value = scval.to_map({scval.to_symbol(k): v for k, v in built["fields"].items()})
    escrow = sv.decode_escrow(value)
    assert escrow.payer == built["payer"]
    assert escrow.payee == built["payee"]
    assert escrow.token == TOKEN_ID
    assert escrow.amount == 2**100
    assert escrow.condition_ref == "order-42"
    assert escrow.status is EscrowStatus.FUNDED
    assert escrow.releasers == (built["releaser"],)
    assert escrow.threshold == 1
    assert escrow.refund_after == 1_900_000_000
    assert escrow.payees == (PayeeShare(built["payee"], 10_000),)
    assert escrow.refund_to == built["payer"]
    assert escrow.accepted_at is None
    assert escrow.fee_bps is None
    assert escrow.extra == {"future_field": 7}


def test_decode_escrow_tolerates_older_deployments() -> None:
    built = _escrow_map()
    for missing in ("payees", "requires_acceptance", "accepted_at", "refund_to", "fee_bps"):
        del built["fields"][missing]
    value = scval.to_map({scval.to_symbol(k): v for k, v in built["fields"].items()})
    escrow = sv.decode_escrow(value)
    assert escrow.payees == ()
    assert escrow.requires_acceptance is None


def test_decode_escrow_missing_required_field() -> None:
    built = _escrow_map()
    del built["fields"]["amount"]
    value = scval.to_map({scval.to_symbol(k): v for k, v in built["fields"].items()})
    with pytest.raises(ValueError, match="amount"):
        sv.decode_escrow(value)


def test_vesting_schedule_encodes_with_sorted_struct_keys() -> None:
    encoded = sv.vesting_schedule(VestingSchedule(start=1_000, end=2_000, cliff=1_250))
    assert encoded.map is not None
    keys = [entry.key.sym.sc_symbol.decode() for entry in encoded.map.sc_map]
    assert keys == ["cliff", "end", "start"]
    assert scval.to_native(encoded) == {"cliff": 1_250, "end": 2_000, "start": 1_000}


def test_vesting_schedule_encodes_none_cliff_as_void() -> None:
    encoded = sv.vesting_schedule(VestingSchedule(start=1_000, end=2_000))
    assert encoded.map is not None
    by_key = {entry.key.sym.sc_symbol.decode(): entry.val for entry in encoded.map.sc_map}
    assert by_key["cliff"].type == scval.to_void().type
    assert scval.from_uint64(by_key["start"]) == 1_000
    assert scval.from_uint64(by_key["end"]) == 2_000


@pytest.mark.parametrize(
    "schedule",
    [
        VestingSchedule(start=1_000, end=1_000),
        VestingSchedule(start=2_000, end=1_000),
        VestingSchedule(start=1_000, end=2_000, cliff=999),
        VestingSchedule(start=1_000, end=2_000, cliff=2_001),
    ],
)
def test_vesting_schedule_rejects_invalid_bounds(schedule: VestingSchedule) -> None:
    with pytest.raises(InvalidVestingScheduleError) as info:
        sv.vesting_schedule(schedule)
    assert info.value.code == 49
    assert info.value.contract_error == "InvalidVestingSchedule"


def test_vesting_schedule_allows_cliff_at_start_and_end_boundaries() -> None:
    for cliff in (1_000, 2_000):
        encoded = sv.vesting_schedule(VestingSchedule(start=1_000, end=2_000, cliff=cliff))
        assert sv.decode_vesting_schedule(encoded) == VestingSchedule(
            start=1_000, end=2_000, cliff=cliff
        )


@pytest.mark.parametrize(
    "bad",
    [
        {"start": 1, "end": 2},
        VestingSchedule(start=-1, end=10),
        VestingSchedule(start=1, end=2**64),
        VestingSchedule(start=1, end=10, cliff=-1),
        VestingSchedule(start=True, end=10),  # type: ignore[arg-type]
    ],
)
def test_vesting_schedule_rejects_bad_types_and_u64_overflow(bad: object) -> None:
    with pytest.raises(InvalidArgumentError):
        sv.vesting_schedule(bad)


def test_decode_i128() -> None:
    assert sv.decode_i128(scval.to_int128(2**100)) == 2**100


def test_decode_vesting_info() -> None:
    raw = scval.to_map(
        {
            scval.to_symbol("claimable_amount"): scval.to_int128(300),
            scval.to_symbol("schedule"): sv.vesting_schedule(
                VestingSchedule(start=1_000, end=2_000, cliff=1_200)
            ),
            scval.to_symbol("total_amount"): scval.to_int128(2**80),
            scval.to_symbol("vested_amount"): scval.to_int128(500),
            scval.to_symbol("withdrawn_amount"): scval.to_int128(200),
        }
    )
    info = sv.decode_vesting_info(raw)
    assert info == VestingInfo(
        schedule=VestingSchedule(start=1_000, end=2_000, cliff=1_200),
        total_amount=2**80,
        vested_amount=500,
        withdrawn_amount=200,
        claimable_amount=300,
    )


def test_decode_vesting_info_missing_field_raises() -> None:
    raw = scval.to_map(
        {
            scval.to_symbol("schedule"): sv.vesting_schedule(VestingSchedule(start=1, end=2)),
            scval.to_symbol("total_amount"): scval.to_int128(10),
            scval.to_symbol("vested_amount"): scval.to_int128(5),
            scval.to_symbol("withdrawn_amount"): scval.to_int128(0),
        }
    )
    with pytest.raises(ValueError, match="claimable_amount"):
        sv.decode_vesting_info(raw)


def test_decode_option_escrow_list() -> None:
    built = _escrow_map()
    record = scval.to_map({scval.to_symbol(k): v for k, v in built["fields"].items()})
    decoded = sv.decode_option_escrow_list(scval.to_vec([record, scval.to_void(), record]))
    assert len(decoded) == 3
    assert decoded[0] is not None and decoded[0].payer == built["payer"]
    assert decoded[1] is None
    assert decoded[2] is not None and decoded[2].payee == built["payee"]
    assert sv.decode_option_escrow_list(scval.to_vec([])) == []
    with pytest.raises(ValueError, match="vector"):
        sv.decode_option_escrow_list(scval.to_uint64(1))
