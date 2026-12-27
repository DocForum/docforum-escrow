"""Conversions between Python values and the contract's Soroban ``SCVal`` types.

Encoders validate before anything is sent, so a bad argument raises
:class:`~docforum_escrow.errors.InvalidArgumentError` instead of costing a
simulation round trip. Decoders turn ``get_escrow`` / ``get_status`` return
values into :mod:`docforum_escrow.types` objects.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Any, TypeVar

from stellar_sdk import Address, scval, xdr

from .errors import (
    ContractError,
    InvalidArgumentError,
    InvalidVestingScheduleError,
    contract_error,
)
from .types import (
    Contribution,
    CreateItem,
    Escrow,
    EscrowStatus,
    PayeeShare,
    PooledData,
    RecurringSchedule,
    SettleAction,
    SolvencyReport,
    VestingInfo,
    VestingSchedule,
)

T = TypeVar("T")

I128_MIN = -(2**127)
I128_MAX = 2**127 - 1
U64_MAX = 2**64 - 1
U32_MAX = 2**32 - 1
#: ``MAX_CONDITION_REF_LEN`` in ``contracts/escrow/src/constants.rs`` (bytes).
MAX_CONDITION_REF_LEN = 64


def _require_int(name: str, value: Any) -> int:
    # bool is an int subclass; True as an amount is always a bug.
    if isinstance(value, bool) or not isinstance(value, int):
        raise InvalidArgumentError(f"{name} must be an int, got {type(value).__name__}")
    return value


def address(name: str, value: Any) -> xdr.SCVal:
    """An account (``G...``) or contract (``C...``) strkey as an ``Address``."""
    if not isinstance(value, str):
        raise InvalidArgumentError(f"{name} must be a strkey string")
    try:
        return scval.to_address(Address(value))
    except Exception as exc:  # stellar_sdk raises ValueError and its own types
        raise InvalidArgumentError(f"{name} is not a valid Stellar address: {value!r}") from exc


def address_vec(name: str, values: Sequence[Any]) -> xdr.SCVal:
    """A Soroban ``Vec<Address>`` (releaser sets and approval lists)."""
    if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
        raise InvalidArgumentError(f"{name} must be a sequence of strkeys")
    return scval.to_vec([address(f"{name}[{index}]", value) for index, value in enumerate(values)])


def i128(name: str, value: Any) -> xdr.SCVal:
    """An ``i128``. Python ints are unbounded, so the range is checked here."""
    value = _require_int(name, value)
    if not I128_MIN <= value <= I128_MAX:
        raise InvalidArgumentError(f"{name} is outside the i128 range")
    return scval.to_int128(value)


def positive_i128(name: str, value: Any) -> xdr.SCVal:
    """An ``i128`` that must be > 0 (the contract's ``InvalidAmount`` rule)."""
    if _require_int(name, value) <= 0:
        raise InvalidArgumentError(f"{name} must be greater than zero")
    return i128(name, value)


def u64(name: str, value: Any) -> xdr.SCVal:
    value = _require_int(name, value)
    if not 0 <= value <= U64_MAX:
        raise InvalidArgumentError(f"{name} is outside the u64 range")
    return scval.to_uint64(value)


def u64_vec(name: str, values: Sequence[Any]) -> xdr.SCVal:
    """A Soroban ``Vec<u64>`` (escrow id batches)."""
    if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
        raise InvalidArgumentError(f"{name} must be a sequence of u64 ints")
    return scval.to_vec([u64(f"{name}[{index}]", value) for index, value in enumerate(values)])


def u32(name: str, value: Any) -> xdr.SCVal:
    value = _require_int(name, value)
    if not 0 <= value <= U32_MAX:
        raise InvalidArgumentError(f"{name} is outside the u32 range")
    return scval.to_uint32(value)


def boolean(name: str, value: Any) -> xdr.SCVal:
    if not isinstance(value, bool):
        raise InvalidArgumentError(f"{name} must be a bool")
    return scval.to_bool(value)


def condition_ref(value: Any) -> xdr.SCVal:
    """The opaque ``condition_ref`` string, at most 64 UTF-8 bytes.

    It is public on-chain forever: pass an opaque id, never personal data.
    """
    if not isinstance(value, str):
        raise InvalidArgumentError("condition_ref must be a str")
    if len(value.encode("utf-8")) > MAX_CONDITION_REF_LEN:
        raise InvalidArgumentError(f"condition_ref is longer than {MAX_CONDITION_REF_LEN} bytes")
    return scval.to_string(value)


def option(value: T | None, encode: Callable[[T], xdr.SCVal]) -> xdr.SCVal:
    """A Soroban ``Option<T>``: ``None`` is void, ``Some(x)`` is ``x`` itself."""
    return scval.to_void() if value is None else encode(value)


def vesting_schedule(value: Any) -> xdr.SCVal:
    """A ``VestingSchedule`` struct (``SCMap`` with sorted symbol keys).

    Validates ``u64`` timestamp types first, then checks the contract's
    schedule bounds (``start < end`` and ``start <= cliff <= end``), raising
    :class:`~docforum_escrow.errors.InvalidVestingScheduleError` on invalid
    bounds before any request is sent.
    """
    if not isinstance(value, VestingSchedule):
        raise InvalidArgumentError(
            f"schedule must be a VestingSchedule, got {type(value).__name__}"
        )
    start_val = u64("schedule.start", value.start)
    end_val = u64("schedule.end", value.end)
    cliff_val = option(value.cliff, lambda v: u64("schedule.cliff", v))
    if value.start >= value.end:
        raise InvalidVestingScheduleError(
            "vesting schedule start must be before end (InvalidVestingSchedule)"
        )
    if value.cliff is not None and (value.cliff < value.start or value.cliff > value.end):
        raise InvalidVestingScheduleError(
            "vesting cliff must be between start and end (InvalidVestingSchedule)"
        )
    # Soroban encodes structs as SCMap with symbol keys in alphabetical order.
    return scval.to_map(
        {
            scval.to_symbol("cliff"): cliff_val,
            scval.to_symbol("end"): end_val,
            scval.to_symbol("start"): start_val,
        }
    )


def create_item(name: str, value: Any) -> xdr.SCVal:
    """A ``CreateItem`` struct (``SCMap`` with sorted symbol keys)."""
    if not isinstance(value, CreateItem):
        raise InvalidArgumentError(f"{name} must be a CreateItem, got {type(value).__name__}")
    return scval.to_map(
        {
            scval.to_symbol("amount"): positive_i128(f"{name}.amount", value.amount),
            scval.to_symbol("condition_ref"): condition_ref(value.condition_ref),
            scval.to_symbol("payee"): address(f"{name}.payee", value.payee),
            scval.to_symbol("refund_after"): option(
                value.refund_after, lambda v: u64(f"{name}.refund_after", v)
            ),
            scval.to_symbol("releaser"): address(f"{name}.releaser", value.releaser),
            scval.to_symbol("token"): address(f"{name}.token", value.token),
        }
    )


def settle_op(name: str, value: Any) -> xdr.SCVal:
    """One ``(u64, SettleAction)`` tuple; a unit variant is ``Vec[Symbol(name)]``."""
    if not isinstance(value, tuple) or len(value) != 2:
        raise InvalidArgumentError(f"{name} must be an (escrow_id, SettleAction) tuple")
    escrow_id, action = value
    if not isinstance(action, SettleAction):
        raise InvalidArgumentError(f"{name} action must be a SettleAction")
    return scval.to_vec(
        [u64(f"{name} escrow_id", escrow_id), scval.to_vec([scval.to_symbol(action.value)])]
    )


# ── decoding ──


def _native(value: Any) -> Any:
    """``scval.to_native`` output with ``Address`` objects turned into strkeys."""
    if isinstance(value, Address):
        return value.address
    if isinstance(value, list):
        return [_native(v) for v in value]
    if isinstance(value, dict):
        return {_native(k): _native(v) for k, v in value.items()}
    return value


def to_native(value: xdr.SCVal) -> Any:
    return _native(scval.to_native(value))


def decode_u64(value: xdr.SCVal) -> int:
    return scval.from_uint64(value)


def decode_option_u64(value: xdr.SCVal) -> int | None:
    """Decode a Soroban ``Option<u64>``: void is ``None``, otherwise a u64."""
    if value.type == xdr.SCValType.SCV_VOID:
        return None
    return scval.from_uint64(value)


def decode_i128(value: xdr.SCVal) -> int:
    return scval.from_int128(value)


def decode_string(value: xdr.SCVal) -> str:
    native = to_native(value)
    if isinstance(native, bytes):
        native = native.decode()
    if not isinstance(native, str):
        raise ValueError(f"expected a string, got {type(native).__name__}")
    return native


def decode_bool(value: xdr.SCVal) -> bool:
    native = to_native(value)
    if not isinstance(native, bool):
        raise ValueError(f"expected a bool, got {type(native).__name__}")
    return native


def decode_option_address(value: xdr.SCVal) -> str | None:
    """``Option<Address>``: void is ``None``, ``Some(a)`` is the address itself."""
    if value.type == xdr.SCValType.SCV_VOID:
        return None
    native = to_native(value)
    if not isinstance(native, str):
        raise ValueError(f"expected an address, got {type(native).__name__}")
    return native


def decode_address_list(value: xdr.SCVal) -> list[str]:
    native = to_native(value)
    if not isinstance(native, list) or not all(isinstance(a, str) for a in native):
        raise ValueError("expected a vector of addresses")
    return list(native)


def decode_solvency(value: xdr.SCVal) -> SolvencyReport:
    """``solvency`` returns ``(balance, liabilities)``, a two-element vector of i128."""
    native = to_native(value)
    if (
        not isinstance(native, list)
        or len(native) != 2
        or not all(isinstance(n, int) and not isinstance(n, bool) for n in native)
    ):
        raise ValueError("solvency must return two i128 values")
    balance, liabilities = native
    return SolvencyReport(balance=balance, liabilities=liabilities, solvent=balance >= liabilities)


def decode_status(value: xdr.SCVal | Any) -> EscrowStatus:
    """A unit enum variant, which Soroban encodes as ``Vec[Symbol(name)]``."""
    native = to_native(value) if isinstance(value, xdr.SCVal) else value
    if isinstance(native, list) and len(native) == 1:
        native = native[0]
    try:
        return EscrowStatus(native)
    except ValueError as exc:
        raise ValueError(f"unknown EscrowStatus variant: {native!r}") from exc


_KNOWN_FIELDS = {
    "payer",
    "payee",
    "token",
    "amount",
    "condition_ref",
    "status",
    "releasers",
    "threshold",
    "refund_after",
    "notify_payee",
    "payees",
    "requires_acceptance",
    "accepted_at",
    "refund_to",
    "release_not_before",
    "fee_recipient",
    "fee_bps",
}


def decode_pooled(value: xdr.SCVal) -> PooledData:
    """``PooledData`` (a struct map). A missing ``release_deadline`` decodes as ``None``."""
    data = to_native(value)
    if not isinstance(data, dict):
        raise ValueError("PooledData must decode to a map")
    try:
        target = data["funding_target"]
        deadline = data["funding_deadline"]
        release = data.get("release_deadline")
        if isinstance(target, bool) or not isinstance(target, int):
            raise ValueError("PooledData.funding_target must be an int")
        if isinstance(deadline, bool) or not isinstance(deadline, int):
            raise ValueError("PooledData.funding_deadline must be an int")
        if release is not None and (isinstance(release, bool) or not isinstance(release, int)):
            raise ValueError("PooledData.release_deadline must be an int or None")
        return PooledData(
            funding_target=target,
            funding_deadline=deadline,
            release_deadline=release,
        )
    except KeyError as exc:
        raise ValueError(f"PooledData is missing field {exc.args[0]!r}") from exc


def decode_contribution(value: xdr.SCVal) -> Contribution | None:
    """``Option<Contribution>``: void is ``None``; a map decodes to ``Contribution``."""
    if value.type == xdr.SCValType.SCV_VOID:
        return None
    data = to_native(value)
    if data is None:
        return None
    if not isinstance(data, dict):
        raise ValueError("Contribution must decode to a map")
    try:
        amount = data["amount"]
        refunded = data["refunded"]
        if isinstance(amount, bool) or not isinstance(amount, int):
            raise ValueError("Contribution.amount must be an int")
        if not isinstance(refunded, bool):
            raise ValueError("Contribution.refunded must be a bool")
        return Contribution(amount=amount, refunded=refunded)
    except KeyError as exc:
        raise ValueError(f"Contribution is missing field {exc.args[0]!r}") from exc


def decode_escrow(value: xdr.SCVal) -> Escrow:
    """``EscrowData`` (a struct, so an ``SCMap`` keyed by field symbols)."""
    data = to_native(value)
    if not isinstance(data, dict):
        raise ValueError("EscrowData must decode to a map")
    try:
        payees = tuple(
            PayeeShare(payee=share["payee"], basis_points=int(share["basis_points"]))
            for share in data.get("payees") or ()
        )
        return Escrow(
            payer=data["payer"],
            payee=data["payee"],
            token=data["token"],
            amount=int(data["amount"]),
            condition_ref=data["condition_ref"],
            status=decode_status(data["status"]),
            releasers=tuple(data["releasers"]),
            threshold=int(data["threshold"]),
            refund_after=data.get("refund_after"),
            notify_payee=bool(data.get("notify_payee", False)),
            payees=payees,
            requires_acceptance=data.get("requires_acceptance"),
            accepted_at=data.get("accepted_at"),
            refund_to=data.get("refund_to"),
            release_not_before=data.get("release_not_before"),
            fee_recipient=data.get("fee_recipient"),
            fee_bps=data.get("fee_bps"),
            extra={k: v for k, v in data.items() if k not in _KNOWN_FIELDS},
        )
    except KeyError as exc:
        raise ValueError(f"EscrowData is missing field {exc.args[0]!r}") from exc


def decode_schedule(value: xdr.SCVal) -> RecurringSchedule:
    """``RecurringSchedule`` (a struct, so an ``SCMap`` keyed by field symbols)."""
    data = to_native(value)
    if not isinstance(data, dict):
        raise ValueError("RecurringSchedule must decode to a map")
    try:
        refund_after_seconds = data["refund_after_seconds"]
        return RecurringSchedule(
            payer=data["payer"],
            payee=data["payee"],
            token=data["token"],
            amount=int(data["amount"]),
            condition_ref=decode_native_string(data["condition_ref"]),
            releaser=data["releaser"],
            refund_after_seconds=None
            if refund_after_seconds is None
            else int(refund_after_seconds),
            period_seconds=int(data["period_seconds"]),
            total_periods=int(data["total_periods"]),
            periods_funded=int(data["periods_funded"]),
            next_due=int(data["next_due"]),
            cancelled=bool(data["cancelled"]),
        )
    except KeyError as exc:
        raise ValueError(f"RecurringSchedule is missing field {exc.args[0]!r}") from exc


def decode_native_string(native: Any) -> str:
    if isinstance(native, bytes):
        native = native.decode()
    if not isinstance(native, str):
        raise ValueError(f"expected a string, got {type(native).__name__}")
    return native


def decode_u64_list(value: xdr.SCVal) -> list[int]:
    """``Vec<u64>`` returned by ``create_escrows``."""
    if value.type != xdr.SCValType.SCV_VEC or value.vec is None:
        raise ValueError(f"expected a vector of u64, got {value.type}")
    return [scval.from_uint64(item) for item in value.vec.sc_vec]


def decode_settle_results(value: xdr.SCVal) -> list[ContractError | None]:
    """``Vec<Result<(), Error>>`` returned by ``settle_many``.

    ``Ok(())`` is void and ``Err`` is an ``SCV_ERROR`` carrying the contract code.
    """
    if value.type != xdr.SCValType.SCV_VEC or value.vec is None:
        raise ValueError(f"expected a vector of results, got {value.type}")
    results: list[ContractError | None] = []
    for index, item in enumerate(value.vec.sc_vec):
        if item.type == xdr.SCValType.SCV_VOID:
            results.append(None)
        elif (
            item.type == xdr.SCValType.SCV_ERROR
            and item.error is not None
            and item.error.contract_code is not None
        ):
            results.append(contract_error(item.error.contract_code.uint32))
        else:
            raise ValueError(f"settle_many result {index} is neither Ok nor a contract error")
    return results


def decode_option_escrow_list(value: xdr.SCVal) -> list[Escrow | None]:
    """``Vec<Option<EscrowData>>`` returned by ``get_escrows``."""
    if value.type != xdr.SCValType.SCV_VEC:
        raise ValueError(f"expected a vector of optional EscrowData, got {value.type}")
    items = value.vec.sc_vec if value.vec is not None else []
    return [None if item.type == xdr.SCValType.SCV_VOID else decode_escrow(item) for item in items]


def _require_decoded_int(label: str, value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{label} must be an int, got {type(value).__name__}")
    return value


def decode_vesting_schedule(value: xdr.SCVal | Any) -> VestingSchedule:
    """``VestingSchedule`` (a struct, so an ``SCMap`` keyed by field symbols)."""
    data = to_native(value) if isinstance(value, xdr.SCVal) else value
    if not isinstance(data, dict):
        raise ValueError("VestingSchedule must decode to a map")
    try:
        start = _require_decoded_int("VestingSchedule.start", data["start"])
        end = _require_decoded_int("VestingSchedule.end", data["end"])
    except KeyError as exc:
        raise ValueError(f"VestingSchedule is missing field {exc.args[0]!r}") from exc
    raw_cliff = data.get("cliff")
    cliff = None if raw_cliff is None else _require_decoded_int("VestingSchedule.cliff", raw_cliff)
    return VestingSchedule(start=start, end=end, cliff=cliff)


def decode_vesting_info(value: xdr.SCVal) -> VestingInfo:
    """``VestingInfo`` returned by ``get_vesting(escrow_id)``."""
    data = to_native(value)
    if not isinstance(data, dict):
        raise ValueError("VestingInfo must decode to a map")
    try:
        return VestingInfo(
            schedule=decode_vesting_schedule(data["schedule"]),
            total_amount=_require_decoded_int("VestingInfo.total_amount", data["total_amount"]),
            vested_amount=_require_decoded_int("VestingInfo.vested_amount", data["vested_amount"]),
            withdrawn_amount=_require_decoded_int(
                "VestingInfo.withdrawn_amount", data["withdrawn_amount"]
            ),
            claimable_amount=_require_decoded_int(
                "VestingInfo.claimable_amount", data["claimable_amount"]
            ),
        )
    except KeyError as exc:
        raise ValueError(f"VestingInfo is missing field {exc.args[0]!r}") from exc
