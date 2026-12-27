"""Value types returned by the escrow client."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from .errors import ContractError

__all__ = [
    "CreateEscrowResult",
    "CreateScheduleResult",
    "Escrow",
    "EscrowStatus",
    "Contribution",
    "CreateItem",
    "FundNextResult",
    "PayeeShare",
    "PooledData",
    "RecurringSchedule",
    "SettleAction",
    "SettleOutcome",
    "SolvencyReport",
    "TxResult",
    "VestingInfo",
    "VestingSchedule",
    "WithdrawResult",
]


class EscrowStatus(str, Enum):
    """The contract's ``EscrowStatus``. ``Funded`` is the only non-terminal state."""

    FUNDED = "Funded"
    RELEASED = "Released"
    REFUNDED = "Refunded"
    CANCELLED = "Cancelled"

    @property
    def is_terminal(self) -> bool:
        return self is not EscrowStatus.FUNDED


@dataclass(frozen=True)
class PayeeShare:
    """One direct release recipient and its share in basis points (10 000 = 100 %)."""

    payee: str
    basis_points: int


@dataclass(frozen=True)
class Escrow:
    """The contract's ``EscrowData`` record, as returned by ``get_escrow``.

    ``amount`` is a Python ``int`` because the contract stores an ``i128``;
    never convert it to ``float``. Addresses are strkeys (``G...`` or
    ``C...``). Fields a deployment does not have yet are ``None``; fields
    this SDK does not know are kept, decoded, in ``extra``.
    """

    payer: str
    payee: str
    token: str
    amount: int
    condition_ref: str
    status: EscrowStatus
    releasers: tuple[str, ...]
    threshold: int
    refund_after: int | None = None
    notify_payee: bool = False
    payees: tuple[PayeeShare, ...] = ()
    requires_acceptance: bool | None = None
    accepted_at: int | None = None
    refund_to: str | None = None
    release_not_before: int | None = None
    fee_recipient: str | None = None
    fee_bps: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class TxResult:
    """A confirmed state-changing transaction."""

    tx_hash: str
    ledger: int | None = None


@dataclass(frozen=True)
class CreateItem:
    """One escrow in a ``create_escrows`` batch."""

    payee: str
    token: str
    amount: int
    condition_ref: str
    releaser: str
    refund_after: int | None = None


class SettleAction(str, Enum):
    """What one ``settle_many`` operation does."""

    RELEASE = "Release"
    REFUND = "Refund"


@dataclass(frozen=True)
class SettleOutcome:
    """The contract's result for one ``settle_many`` operation.

    ``error`` is ``None`` when this call settled the escrow. Otherwise it is the
    typed contract error, and the escrow was not touched.
    """

    escrow_id: int
    action: SettleAction
    error: ContractError | None = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass(frozen=True)
class CreateEscrowResult:
    """A confirmed ``create_escrow``: the new escrow's id and its transaction."""

    escrow_id: int
    tx_hash: str
    ledger: int | None = None


@dataclass(frozen=True)
class PooledData:
    """A pooled escrow's immutable funding configuration, from ``get_pooled``.

    ``funding_target`` and ``funding_deadline`` are always present.
    ``release_deadline`` is ``None`` when the pool has no release deadline or
    the deployment predates that field.
    """

    funding_target: int
    funding_deadline: int
    release_deadline: int | None = None


@dataclass(frozen=True)
class Contribution:
    """One contributor's record on a pooled escrow, from ``get_contribution``.

    ``amount`` accumulates every accepted contribution; ``refunded`` is true
    once that contributor has claimed their refund.
    """

    amount: int
    refunded: bool


@dataclass(frozen=True)
class SolvencyReport:
    """The contract's backing for one token, from ``solvency(token)``.

    ``balance`` is what the contract holds and ``liabilities`` the sum of every
    still-``Funded`` escrow in that token, both in the token's smallest unit.
    ``solvent`` is ``balance >= liabilities``, as in the Go SDK.
    """

    balance: int
    liabilities: int
    solvent: bool


@dataclass(frozen=True)
class RecurringSchedule:
    """The contract's ``RecurringSchedule`` record (ADR 0015), from ``get_schedule``.

    ``amount`` is the raw token amount pulled each period (an ``i128``).
    ``next_due`` is a ledger timestamp in unix seconds. ``refund_after_seconds``
    is relative: each period escrow's ``refund_after`` is its funding time plus
    this window; ``None`` means no refund deadline.
    """

    payer: str
    payee: str
    token: str
    amount: int
    condition_ref: str
    releaser: str
    refund_after_seconds: int | None
    period_seconds: int
    total_periods: int
    periods_funded: int
    next_due: int
    cancelled: bool

    @property
    def allowance_total(self) -> int:
        """``total_periods * amount``: the allowance that covers every period."""
        return self.total_periods * self.amount

    @property
    def allowance_remaining(self) -> int:
        """The allowance the periods not yet funded still need (0 once cancelled)."""
        if self.cancelled:
            return 0
        return (self.total_periods - self.periods_funded) * self.amount


@dataclass(frozen=True)
class CreateScheduleResult:
    """A confirmed ``create_schedule``: the new schedule's id and its transaction."""

    schedule_id: int
    tx_hash: str
    ledger: int | None = None


@dataclass(frozen=True)
class FundNextResult:
    """A confirmed ``fund_next``: the new period escrow's id and its transaction."""

    escrow_id: int
    tx_hash: str
    ledger: int | None = None


@dataclass(frozen=True)
class VestingSchedule:
    """Linear vesting schedule for a streamed escrow (``create_streamed_escrow``).

    Timestamps are Unix seconds matching Soroban ledger timestamps (``u64``).
    ``start`` must be strictly less than ``end``, and ``cliff`` (when set)
    must satisfy ``start <= cliff <= end``.
    """

    start: int
    end: int
    cliff: int | None = None


@dataclass(frozen=True)
class VestingInfo:
    """Current on-chain vesting state returned by ``get_vesting(escrow_id)``.

    All amounts are plain Python ``int`` values in the token's smallest unit
    (``i128`` on-chain).
    """

    schedule: VestingSchedule
    total_amount: int
    vested_amount: int
    withdrawn_amount: int
    claimable_amount: int


@dataclass(frozen=True)
class WithdrawResult:
    """A confirmed ``withdraw``: the amount paid by the contract and its transaction."""

    amount: int
    tx_hash: str
    ledger: int | None = None
