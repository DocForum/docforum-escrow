"""A thin, synchronous Python client for the ``docforum-escrow`` contract.

It mirrors the TypeScript SDK's core surface (``createEscrow``,
``getStatus``, ``getEscrow``, ``release``, ``refund``), the single-party
amendments (``createEscrowWithAcceptance``, ``accept``, ``cancel``,
``topUp``, ``transferPayee``) and pooled escrows (``createPooledEscrow``,
``createPooledQuorumEscrow``, ``contribute``, ``claimRefund``,
``closeFailedRound``, ``getPooled``, ``getContribution``) on top of the
Stellar Python SDK's Soroban RPC client. Every state-changing call runs the full
Soroban flow explicitly:

1. load the signer's account for its sequence number;
2. build an ``InvokeHostFunction`` transaction and ``prepare_transaction``
   it (simulate, then apply the footprint, resource fee and auth entries);
3. sign the envelope with the configured keypair;
4. ``send_transaction``, then poll until the transaction is final;
5. decode the return value from the transaction meta.

A contract error during simulation is raised as a typed
:class:`~docforum_escrow.errors.ContractError` before any fee is spent.

Testnet and local networks only: the client refuses the public-network
passphrase (``ARCHITECTURE_ESSENTIALS.md`` hard rule 4).
"""

from __future__ import annotations

import re
import threading
from collections.abc import Callable, Iterable, Iterator, Sequence
from typing import Any, Literal, overload

from stellar_sdk import (
    Account,
    Address,
    Keypair,
    Network,
    SorobanServer,
    StrKey,
    TransactionBuilder,
    TransactionEnvelope,
    scval,
    xdr,
)
from stellar_sdk.auth import authorize_entry
from stellar_sdk.exceptions import (
    BaseRequestError,
    PrepareTransactionException,
    SdkError,
)
from stellar_sdk.soroban_rpc import (
    EventFilter,
    EventFilterType,
    GetTransactionResponse,
    GetTransactionStatus,
    SendTransactionStatus,
)

from . import scval as sv
from .contract_version import (
    CONTRACT_VERSION_CHECK_MODES,
    MISSING_FUNCTION_PATTERN,
    is_supported_contract_version,
)
from .errors import (
    BatchInterruptedError,
    EscrowError,
    EventCursorExpiredError,
    InvalidArgumentError,
    NetworkMismatchError,
    NotFoundError,
    RequestTimeoutError,
    SignerRequiredError,
    SimulationFailure,
    SubmissionFailure,
    ThresholdNotMetError,
    UnsupportedAuthorizationError,
    UnsupportedContractVersionError,
    VersionUnavailableError,
    contract_error,
    to_escrow_error,
)
from .events import EscrowEvent, EventPage, decode_event
from .types import (
    Contribution,
    CreateEscrowResult,
    CreateItem,
    CreateScheduleResult,
    Escrow,
    EscrowStatus,
    FundNextResult,
    PooledData,
    RecurringSchedule,
    SettleAction,
    SettleOutcome,
    SolvencyReport,
    TxResult,
    VestingInfo,
    VestingSchedule,
    WithdrawResult,
)

__all__ = [
    "EscrowClient",
    "MAX_BATCH_SIZE",
    "MAX_GET_ESCROWS",
    "MAX_SETTLE_OPS",
    "TESTNET_RPC_URL",
    "TESTNET_PASSPHRASE",
]

TESTNET_RPC_URL = "https://soroban-testnet.stellar.org"
TESTNET_PASSPHRASE = Network.TESTNET_NETWORK_PASSPHRASE
_PUBLIC_PASSPHRASE = Network.PUBLIC_NETWORK_PASSPHRASE
# Simulation needs a source account but never checks it exists, so reads
# without a signer use this all-zero account (the same trick the TS SDK uses).
_READ_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
#: ``MAX_RELEASERS`` in ``contracts/escrow/src/constants.rs``.
MAX_RELEASERS = 10
#: ``MAX_BATCH_SIZE`` in ``contracts/escrow/src/constants.rs``.
MAX_BATCH_SIZE = 16
#: ``MAX_SETTLE_OPS`` in ``contracts/escrow/src/constants.rs``.
MAX_SETTLE_OPS = 12
#: ``MAX_GET_ESCROWS`` in ``contracts/escrow/src/constants.rs``.
MAX_GET_ESCROWS = 24
#: Upper bound on the configurable auth-entry lifetime, in ledgers (~17 hours).
MAX_APPROVAL_EXPIRATION_LEDGERS = 1_000
_U64_MAX = 2**64 - 1


class EscrowClient:
    """Client for one deployed escrow contract.

    :param contract_id: the escrow contract's ``C...`` address.
    :param rpc_url: Soroban RPC endpoint; defaults to the SDF testnet RPC.
    :param network_passphrase: defaults to testnet. The public network is
        rejected with :class:`~docforum_escrow.errors.NetworkMismatchError`.
    :param signer: keypair that pays fees and authorizes calls as payer or
        releaser. Reads work without one; writes raise
        :class:`~docforum_escrow.errors.SignerRequiredError`.
    :param server: an existing ``SorobanServer`` (or a test double); when
        given, ``rpc_url`` is ignored.
    :param base_fee: inclusion fee in stroops, before the resource fee.
    :param tx_timeout: seconds a built transaction stays valid.
    :param poll_attempts: how many times to poll ``getTransaction`` (about
        one second apart) before raising ``RequestTimeoutError``.
    :param approval_expiration_ledgers: how many ledgers past the latest one a
        signed approver auth entry stays valid (1–1000).
    :param contract_version_check: ``"off"`` (default), ``"auto"`` or
        ``"required"``. Before the first write the client reads ``version()``
        and rejects a contract outside the supported range
        (:class:`~docforum_escrow.errors.UnsupportedContractVersionError`).
        A deployment without ``version()`` is tolerated under ``auto`` and
        raises :class:`~docforum_escrow.errors.VersionUnavailableError` under
        ``required``. Under ``auto`` a failed lookup (say, a flaky RPC) is not
        remembered, so the next write checks again. Same semantics as the Go
        SDK's ``Config.ContractVersionCheck``.
    """

    def __init__(
        self,
        contract_id: str,
        *,
        rpc_url: str = TESTNET_RPC_URL,
        network_passphrase: str = TESTNET_PASSPHRASE,
        signer: Keypair | None = None,
        server: Any | None = None,
        base_fee: int = 100,
        tx_timeout: int = 300,
        poll_attempts: int = 60,
        approval_expiration_ledgers: int = 100,
        contract_version_check: str = "off",
    ) -> None:
        if not isinstance(contract_id, str) or not StrKey.is_valid_contract(contract_id):
            raise InvalidArgumentError(
                f"contract_id is not a C... contract address: {contract_id!r}"
            )
        if network_passphrase == _PUBLIC_PASSPHRASE:
            raise NetworkMismatchError(
                "docforum-escrow is testnet-only; the public network is refused "
                "until the Phase E4 security review is complete",
                expected=TESTNET_PASSPHRASE,
                actual=network_passphrase,
            )
        if signer is not None and signer.signing_key is None:
            raise InvalidArgumentError("signer must be a Keypair with a secret key")
        if not 1 <= approval_expiration_ledgers <= MAX_APPROVAL_EXPIRATION_LEDGERS:
            raise InvalidArgumentError(
                "approval_expiration_ledgers must be between 1 and "
                f"{MAX_APPROVAL_EXPIRATION_LEDGERS}"
            )
        if contract_version_check not in CONTRACT_VERSION_CHECK_MODES:
            raise InvalidArgumentError(
                f"contract_version_check must be one of {CONTRACT_VERSION_CHECK_MODES}, "
                f"got {contract_version_check!r}"
            )
        self.contract_version_check = contract_version_check
        self._version_lock = threading.Lock()
        self._version_checked = False
        self.contract_id = contract_id
        self.network_passphrase = network_passphrase
        self.signer = signer
        self.server = server if server is not None else SorobanServer(rpc_url)
        self.base_fee = base_fee
        self.tx_timeout = tx_timeout
        self.poll_attempts = poll_attempts
        self.approval_expiration_ledgers = approval_expiration_ledgers

    # ── network ──

    def check_network(self) -> None:
        """Raise ``NetworkMismatchError`` if the RPC serves another network."""
        try:
            actual = self.server.get_network().passphrase
        except (BaseRequestError, SdkError) as exc:
            raise to_escrow_error(exc) from exc
        if actual != self.network_passphrase:
            raise NetworkMismatchError(
                f'RPC network passphrase mismatch: expected "{self.network_passphrase}", '
                f'got "{actual}"',
                expected=self.network_passphrase,
                actual=actual,
            )

    # ── writes ──

    def create_escrow(
        self,
        *,
        payee: str,
        token: str,
        amount: int,
        condition_ref: str,
        releaser: str | None = None,
        payer: str | None = None,
        refund_after: int | None = None,
        notify_payee: bool = False,
        refund_to: str | None = None,
        fee_recipient: str | None = None,
        fee_bps: int | None = None,
        unique_ref: bool = False,
        release_not_before: int | None = None,
    ) -> CreateEscrowResult:
        """Lock ``amount`` of ``token`` from the payer into a new escrow.

        ``payer`` and ``releaser`` default to the signer. ``payer``, if given,
        must be the signer: this client authorizes the transfer itself.
        ``amount`` is an ``int`` in the token's smallest unit (an ``i128``
        on-chain). ``condition_ref`` is public on-chain forever: use an opaque
        id. ``fee_recipient`` and ``fee_bps`` are set together or not at all.
        Set ``unique_ref=True`` to enforce one escrow per (payer, condition_ref)
        pair; a duplicate raises ``DuplicateConditionRefError``, after which
        ``get_unique_escrow`` retrieves the original id. Set
        ``release_not_before`` (unix seconds) to use the time-locked entry point.
        These two options cannot be combined because the contract has no entry
        point supporting both.
        """
        signer = self._require_signer()
        payer = signer.public_key if payer is None else payer
        if payer != signer.public_key:
            raise InvalidArgumentError("payer must be the signer's address")
        releaser = signer.public_key if releaser is None else releaser
        if (fee_recipient is None) != (fee_bps is None):
            raise InvalidArgumentError("fee_recipient and fee_bps must be set together")
        if not isinstance(unique_ref, bool):
            raise InvalidArgumentError("unique_ref must be a bool")
        if unique_ref and release_not_before is not None:
            raise InvalidArgumentError(
                "unique_ref and release_not_before cannot be combined: "
                "the contract has no entry point supporting both"
            )
        if (
            release_not_before is not None
            and refund_after is not None
            and release_not_before > refund_after
        ):
            raise InvalidArgumentError("release_not_before must not be later than refund_after")
        args = [
            sv.address("payer", payer),
            sv.address("payee", payee),
            sv.address("token", token),
            sv.positive_i128("amount", amount),
            sv.condition_ref(condition_ref),
            sv.address("releaser", releaser),
            sv.option(refund_after, lambda v: sv.u64("refund_after", v)),
            sv.boolean("notify_payee", notify_payee),
            sv.option(refund_to, lambda v: sv.address("refund_to", v)),
            sv.option(fee_recipient, lambda v: sv.address("fee_recipient", v)),
            sv.option(fee_bps, lambda v: sv.u32("fee_bps", v)),
        ]
        if unique_ref:
            response, value = self._invoke(
                "create_escrow_with_uniqueness",
                [*args, sv.boolean("unique_ref", True)],
            )
        elif release_not_before is not None:
            release_args = [
                *args[:9],
                sv.option(release_not_before, lambda v: sv.u64("release_not_before", v)),
                *args[9:],
            ]
            response, value = self._invoke("create_escrow_release_time", release_args)
        else:
            # Preserve the original entry point and argument list exactly for
            # callers that do not opt into either new creation variant.
            response, value = self._invoke("create_escrow", args)
        return CreateEscrowResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def create_escrow_with_acceptance(
        self,
        *,
        payee: str,
        token: str,
        amount: int,
        condition_ref: str,
        releaser: str | None = None,
        payer: str | None = None,
        refund_after: int | None = None,
        requires_acceptance: bool = True,
        refund_to: str | None = None,
    ) -> CreateEscrowResult:
        """Lock funds in an escrow that waits for the payee's ``accept``.

        Wraps ``create_escrow_with_acceptance`` (docs/adr/0010). Until the payee
        accepts, the payer may :meth:`cancel`, and release is blocked
        (``AcceptanceRequired``). The entry point has no ``notify_payee``, fee or
        release-time arguments. ``payer`` and ``releaser`` default to the
        signer, and ``payer``, if given, must be the signer.
        """
        payer = self._actor("payer", payer)
        releaser = self._require_signer().public_key if releaser is None else releaser
        args = [
            sv.address("payer", payer),
            sv.address("payee", payee),
            sv.address("token", token),
            sv.positive_i128("amount", amount),
            sv.condition_ref(condition_ref),
            sv.address("releaser", releaser),
            sv.option(refund_after, lambda v: sv.u64("refund_after", v)),
            sv.boolean("requires_acceptance", requires_acceptance),
            sv.option(refund_to, lambda v: sv.address("refund_to", v)),
        ]
        response, value = self._invoke("create_escrow_with_acceptance", args)
        return CreateEscrowResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def create_escrow_with_releasers(
        self,
        *,
        payee: str,
        token: str,
        amount: int,
        condition_ref: str,
        releasers: Sequence[str],
        threshold: int,
        refund_after: int | None = None,
        notify_payee: bool = False,
        refund_to: str | None = None,
        payer: str | None = None,
    ) -> CreateEscrowResult:
        """Lock funds in an M-of-N releaser quorum escrow (ADR 0007).

        ``releasers`` is 1–10 distinct addresses and ``threshold`` is between 1
        and its length, mirroring ``check_releaser_set`` in the contract; the
        escrow contract's own address is rejected. Settle it with
        :meth:`release_with_approvals` / :meth:`refund_with_approvals`, or let a
        timeout :meth:`refund` run once ``refund_after`` passes.
        """
        payer = self._actor("payer", payer)
        checked, threshold = self._releaser_set(releasers, threshold)
        args = [
            sv.address("payer", payer),
            sv.address("payee", payee),
            sv.address("token", token),
            sv.positive_i128("amount", amount),
            sv.condition_ref(condition_ref),
            sv.address_vec("releasers", checked),
            sv.u32("threshold", threshold),
            sv.option(refund_after, lambda v: sv.u64("refund_after", v)),
            sv.boolean("notify_payee", notify_payee),
            sv.option(refund_to, lambda v: sv.address("refund_to", v)),
        ]
        response, value = self._invoke("create_escrow_with_releasers", args)
        return CreateEscrowResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def create_pooled_escrow(
        self,
        *,
        payee: str,
        token: str,
        funding_target: int,
        condition_ref: str,
        funding_deadline: int,
        releaser: str | None = None,
        creator: str | None = None,
        release_deadline: int | None = None,
    ) -> CreateEscrowResult:
        """Open a pooled funding round (contract ``create_pooled_escrow``).

        Creation moves no tokens: contributors call :meth:`contribute` before
        ``funding_deadline`` until ``funding_target`` is reached. ``creator``
        defaults to the signer and, if given, must be the signer. ``releaser``
        defaults to the signer. ``funding_target`` must be positive and
        ``funding_deadline`` a positive unix timestamp in seconds. When
        ``release_deadline`` is set it must be strictly after
        ``funding_deadline`` and the call routes to
        ``create_pooled_release_deadline``.
        """
        creator = self._actor("creator", creator)
        releaser = self._require_signer().public_key if releaser is None else releaser
        target = sv.positive_i128("funding_target", funding_target)
        deadline = sv.u64("funding_deadline", funding_deadline)
        if funding_deadline <= 0:
            raise InvalidArgumentError(
                "funding_deadline must be a positive unix timestamp in seconds"
            )
        args = [
            sv.address("creator", creator),
            sv.address("payee", payee),
            sv.address("token", token),
            target,
            sv.condition_ref(condition_ref),
            sv.address("releaser", releaser),
            deadline,
        ]
        if release_deadline is None:
            function = "create_pooled_escrow"
        else:
            release_value = sv.option(
                release_deadline, lambda value: sv.u64("release_deadline", value)
            )
            if release_deadline <= funding_deadline:
                raise InvalidArgumentError(
                    "release_deadline must be strictly after funding_deadline"
                )
            args.append(release_value)
            function = "create_pooled_release_deadline"
        response, value = self._invoke(function, args)
        return CreateEscrowResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def create_pooled_quorum_escrow(
        self,
        *,
        payee: str,
        token: str,
        funding_target: int,
        condition_ref: str,
        releasers: Sequence[str],
        threshold: int,
        funding_deadline: int,
        creator: str | None = None,
    ) -> CreateEscrowResult:
        """Open a pooled round whose release needs an M-of-N releaser quorum.

        Same funding rules as :meth:`create_pooled_escrow`; ``releasers`` and
        ``threshold`` mirror the contract's ``check_releaser_set``. A fully
        funded round settles through :meth:`release_with_approvals`, and failed
        rounds still refund each contributor with :meth:`claim_refund`.
        """
        creator = self._actor("creator", creator)
        checked, threshold = self._releaser_set(releasers, threshold)
        target = sv.positive_i128("funding_target", funding_target)
        deadline = sv.u64("funding_deadline", funding_deadline)
        if funding_deadline <= 0:
            raise InvalidArgumentError(
                "funding_deadline must be a positive unix timestamp in seconds"
            )
        args = [
            sv.address("creator", creator),
            sv.address("payee", payee),
            sv.address("token", token),
            target,
            sv.condition_ref(condition_ref),
            sv.address_vec("releasers", checked),
            sv.u32("threshold", threshold),
            deadline,
        ]
        response, value = self._invoke("create_pooled_quorum_escrow", args)
        return CreateEscrowResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def contribute(self, escrow_id: int, amount: int, *, payer: str | None = None) -> TxResult:
        """Add ``amount`` to a pooled escrow. The signer is the contributor.

        Accepted only before the funding deadline and while the pooled total
        stays at or under the target; repeated contributions accumulate.
        """
        payer = self._actor("payer", payer)
        return self._transact(
            "contribute",
            [
                sv.u64("escrow_id", escrow_id),
                sv.address("payer", payer),
                sv.positive_i128("amount", amount),
            ],
        )

    def claim_refund(self, escrow_id: int, *, contributor: str | None = None) -> TxResult:
        """Pull the signer's own contribution back from a failed pooled round.

        Available once the funding deadline passed below the target (or after
        the optional release deadline), once per contributor.
        """
        contributor = self._actor("contributor", contributor)
        return self._transact(
            "claim_refund",
            [sv.u64("escrow_id", escrow_id), sv.address("contributor", contributor)],
        )

    def close_failed_round(self, escrow_id: int) -> TxResult:
        """Close an empty failed pooled round as ``Refunded``.

        Permissionless; the configured signer only pays the fee. A round that
        has contributions closes on its last :meth:`claim_refund` instead.
        """
        return self._transact("close_failed_round", [sv.u64("escrow_id", escrow_id)])

    def accept(self, escrow_id: int, *, payee: str | None = None) -> TxResult:
        """Record the payee's acceptance. The signer must be the escrow's payee.

        One-time, only while ``Funded`` and only on an escrow created with the
        acceptance gate (``AcceptanceNotConfigured``, ``AlreadyAccepted``).
        """
        payee = self._actor("payee", payee)
        return self._transact(
            "accept", [sv.u64("escrow_id", escrow_id), sv.address("payee", payee)]
        )

    def cancel(self, escrow_id: int, *, payer: str | None = None) -> TxResult:
        """Withdraw before the payee accepts. The signer must be the escrow's payer.

        Only valid while the escrow is ``Funded``, was created with the
        acceptance gate, and has not been accepted (docs/adr/0010). The funds go
        to ``refund_to`` and the escrow becomes ``Cancelled``.
        """
        payer = self._actor("payer", payer)
        return self._transact(
            "cancel", [sv.u64("escrow_id", escrow_id), sv.address("payer", payer)]
        )

    def top_up(self, escrow_id: int, amount: int, *, payer: str | None = None) -> TxResult:
        """Add ``amount`` to a ``Funded`` escrow. The signer must be the escrow's payer.

        ``amount`` is a positive ``int`` (an ``i128``). Pooled escrows grow through
        contributions instead (``NotSupportedForPooled``), streamed escrows
        can't be topped up (``StreamTopUpUnsupported``), and the call is blocked
        while the contract is paused (``Paused``).
        """
        payer = self._actor("payer", payer)
        return self._transact(
            "top_up",
            [
                sv.u64("escrow_id", escrow_id),
                sv.address("payer", payer),
                sv.positive_i128("amount", amount),
            ],
        )

    def transfer_payee(
        self, escrow_id: int, new_payee: str, *, current_payee: str | None = None
    ) -> TxResult:
        """Reassign future payout rights to ``new_payee``.

        The signer must be the escrow's current payee, and the escrow must be
        ``Funded``. ``new_payee`` may not be this contract (rejected here, and
        by the contract as ``InvalidNewPayee``) or the payer (the contract
        decides that one).
        """
        current_payee = self._actor("current_payee", current_payee)
        if new_payee == self.contract_id:
            raise InvalidArgumentError("new_payee must not be the escrow contract's own address")
        return self._transact(
            "transfer_payee",
            [
                sv.u64("escrow_id", escrow_id),
                sv.address("current_payee", current_payee),
                sv.address("new_payee", new_payee),
            ],
        )

    def rotate_releaser(
        self,
        escrow_id: int,
        new_releaser: str,
        *,
        releaser: Keypair,
        payer: Keypair,
    ) -> TxResult:
        """Replace the releaser of a funded single-releaser escrow.

        Both the current ``releaser`` and the escrow ``payer`` authorize the
        operation. ``payer`` is the transaction source and pays the fee;
        ``releaser`` signs its Soroban authorization entry. If both roles use
        the same account, only one signature is requested.
        """
        self._require_secret_keypair("releaser", releaser)
        self._require_secret_keypair("payer", payer)
        sv.address("new_releaser", new_releaser)
        escrow = self.get_escrow(escrow_id)
        if escrow.status is not EscrowStatus.FUNDED:
            raise InvalidArgumentError("rotate_releaser requires a Funded escrow")
        if len(escrow.releasers) != 1 or escrow.threshold != 1:
            raise InvalidArgumentError(
                "rotate_releaser requires a single-releaser escrow; use the quorum entry point"
            )
        if releaser.public_key != escrow.releasers[0]:
            raise InvalidArgumentError("releaser must be the escrow's current releaser")
        if payer.public_key != escrow.payer:
            raise InvalidArgumentError("payer must be the escrow's payer")
        if new_releaser in (escrow.payee, self.contract_id, releaser.public_key):
            raise InvalidArgumentError(
                "new_releaser must not be the payee, contract, or current releaser"
            )
        extra = () if payer.public_key == releaser.public_key else (releaser,)
        return self._transact(
            "rotate_releaser",
            [
                sv.u64("escrow_id", escrow_id),
                sv.address("caller", releaser.public_key),
                sv.address("new_releaser", new_releaser),
            ],
            extra_signers=extra,
            source_signer=payer,
        )

    def extend_refund_after(
        self,
        escrow_id: int,
        new_deadline: int,
        *,
        payer: Keypair,
        releaser: Keypair,
    ) -> TxResult:
        """Move a funded escrow's refund deadline later.

        The escrow payer and single releaser must both authorize the call.
        ``payer`` is the transaction source and pays the fee; when payer and
        releaser are the same account, the single Soroban authorization is
        signed only once.
        """
        self._require_secret_keypair("payer", payer)
        self._require_secret_keypair("releaser", releaser)
        sv.u64("new_deadline", new_deadline)
        escrow = self.get_escrow(escrow_id)
        if escrow.status is not EscrowStatus.FUNDED:
            raise InvalidArgumentError("extend_refund_after requires a Funded escrow")
        if escrow.refund_after is None or new_deadline <= escrow.refund_after:
            raise InvalidArgumentError(
                "new_deadline must be later than the escrow's current refund deadline"
            )
        if payer.public_key != escrow.payer:
            raise InvalidArgumentError("payer must be the escrow's payer")
        if not escrow.releasers:
            raise InvalidArgumentError("escrow has no releaser")
        if len(escrow.releasers) != 1 or escrow.threshold != 1:
            raise InvalidArgumentError("extend_refund_after requires a single-releaser escrow")
        if releaser.public_key != escrow.releasers[0]:
            raise InvalidArgumentError("releaser must be the escrow's current releaser")
        extra = () if payer.public_key == releaser.public_key else (releaser,)
        return self._transact(
            "extend_refund_after",
            [sv.u64("escrow_id", escrow_id), sv.u64("new_deadline", new_deadline)],
            extra_signers=extra,
            source_signer=payer,
        )

    def create_streamed_escrow(
        self,
        *,
        payee: str,
        token: str,
        amount: int,
        condition_ref: str,
        schedule: VestingSchedule,
        releaser: str | None = None,
        payer: str | None = None,
        refund_after: int | None = None,
    ) -> CreateEscrowResult:
        """Lock ``amount`` of ``token`` in a fixed-total linear vesting stream.

        Wraps ``create_streamed_escrow``. ``payer`` and ``releaser`` default to
        the signer, and ``payer``, if given, must be the signer. ``schedule`` is
        validated client-side before any request, raising
        :class:`~docforum_escrow.errors.InvalidVestingScheduleError` if
        ``start >= end`` or ``cliff`` falls outside ``[start, end]``.
        """
        payer = self._actor("payer", payer)
        releaser = self._require_signer().public_key if releaser is None else releaser
        args = [
            sv.address("payer", payer),
            sv.address("payee", payee),
            sv.address("token", token),
            sv.positive_i128("amount", amount),
            sv.condition_ref(condition_ref),
            sv.address("releaser", releaser),
            sv.option(refund_after, lambda v: sv.u64("refund_after", v)),
            sv.vesting_schedule(schedule),
        ]
        response, value = self._invoke("create_streamed_escrow", args)
        return CreateEscrowResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def withdraw(self, escrow_id: int, *, payee: str | None = None) -> WithdrawResult:
        """Withdraw the currently claimable vested amount from a streamed escrow.

        The signer must be the stream's payee. Returns the exact amount paid by
        the contract (``WithdrawResult.amount``), not a client-side estimate.
        """
        payee = self._actor("payee", payee)
        response, value = self._invoke(
            "withdraw",
            [sv.u64("escrow_id", escrow_id), sv.address("payee", payee)],
        )
        return WithdrawResult(
            amount=sv.decode_i128(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def release(self, escrow_id: int, *, caller: str | None = None) -> TxResult:
        """Pay the escrow out to its payee. The signer must be a releaser."""
        return self._settle("release", escrow_id, caller)

    def refund(self, escrow_id: int, *, caller: str | None = None) -> TxResult:
        """Return the escrow to its ``refund_to`` address.

        The signer must be a releaser, or anyone once ``refund_after`` passed.
        A timeout refund works on a quorum escrow without approvals.
        """
        return self._settle("refund", escrow_id, caller)

    def release_with_approvals(self, escrow_id: int, approvers: Sequence[Keypair]) -> TxResult:
        """Release a quorum escrow with exactly ``threshold`` distinct approvals.

        ``approvers`` must all be members of the escrow's ``releasers``. Each
        keypair signs its own Soroban auth entry; the configured signer pays the
        fee and signs the envelope. Duplicate, empty, under-threshold and
        non-member lists are rejected before anything is simulated or sent.
        """
        return self._settle_with_approvals("release_with_approvals", escrow_id, approvers)

    def refund_with_approvals(self, escrow_id: int, approvers: Sequence[Keypair]) -> TxResult:
        """Refund a quorum escrow with exactly ``threshold`` distinct approvals.

        Same approver rules as :meth:`release_with_approvals`. Refund never pays
        the protocol fee, and the timeout :meth:`refund` path stays available.
        """
        return self._settle_with_approvals("refund_with_approvals", escrow_id, approvers)

    # ── recurring schedules (ADR 0015) ──

    def create_escrows(self, items: Sequence[CreateItem], *, payer: str | None = None) -> list[int]:
        """Create many escrows, up to ``MAX_BATCH_SIZE`` per transaction.

        Returns the new ids in input order. Every item is validated before
        anything is sent. Each chunk is atomic: it creates all of its escrows or
        none. If a later chunk fails, the earlier ones stay committed and
        :class:`~docforum_escrow.errors.BatchInterruptedError` carries their ids;
        if the first chunk fails, its own error is raised.
        """
        encoded = self._encode_batch("items", items, sv.create_item)
        source = sv.address("payer", self._actor("payer", payer))
        ids: list[int] = []
        for start in range(0, len(encoded), MAX_BATCH_SIZE):
            chunk = encoded[start : start + MAX_BATCH_SIZE]
            value = self._invoke_chunk("create_escrows", source, chunk, ids)
            created = sv.decode_u64_list(value)
            if len(created) != len(chunk):
                raise ValueError(f"create_escrows returned {len(created)} ids for {len(chunk)}")
            ids.extend(created)
        return ids

    def settle_many(
        self, ops: Sequence[tuple[int, SettleAction]], *, caller: str | None = None
    ) -> list[SettleOutcome]:
        """Release or refund many escrows, up to ``MAX_SETTLE_OPS`` per transaction.

        Returns one outcome per operation, in input order. The contract settles
        what it can: a rejected operation has its typed error in ``error`` and
        leaves that escrow untouched. A failing payee callback or token transfer
        reverts its whole chunk instead. If that happens after earlier chunks
        committed, :class:`~docforum_escrow.errors.BatchInterruptedError` carries
        their outcomes; if it happens in the first chunk, its own error is raised.
        """
        encoded = self._encode_batch("ops", ops, sv.settle_op)
        source = sv.address("caller", self._actor("caller", caller))
        outcomes: list[SettleOutcome] = []
        for start in range(0, len(encoded), MAX_SETTLE_OPS):
            chunk = encoded[start : start + MAX_SETTLE_OPS]
            value = self._invoke_chunk("settle_many", source, chunk, outcomes)
            results = sv.decode_settle_results(value)
            if len(results) != len(chunk):
                raise ValueError(f"settle_many returned {len(results)} results for {len(chunk)}")
            for (escrow_id, action), error in zip(ops[start:], results, strict=False):
                outcomes.append(SettleOutcome(escrow_id, action, error))
        return outcomes

    def create_schedule(
        self,
        *,
        payee: str,
        token: str,
        amount: int,
        condition_ref: str,
        period_seconds: int,
        total_periods: int,
        first_due: int,
        releaser: str | None = None,
        refund_after_seconds: int | None = None,
        payer: str | None = None,
    ) -> CreateScheduleResult:
        """Record a recurring funding schedule. Nothing is funded yet.

        ``amount`` raw token units are pulled from the payer each period by
        :meth:`fund_next`, under the allowance the payer grants with
        :meth:`approve_schedule_allowance`. ``payer`` and ``releaser`` default
        to the signer; ``payer``, if given, must be the signer. ``first_due`` is
        a unix timestamp; one already passed makes the first period fundable at
        once. ``refund_after_seconds`` is a *relative* window: each period
        escrow's ``refund_after`` is its funding time plus this window.
        ``condition_ref`` is public on-chain forever: use an opaque id.

        Arguments the contract would reject (at creation, or later when
        ``fund_next`` creates a period escrow) raise ``InvalidArgumentError``
        before any request: non-positive ``amount``, zero ``period_seconds`` /
        ``total_periods`` or values outside ``u64`` / ``u32``, a zero
        ``refund_after_seconds``, the escrow contract as payee, releaser or
        payer, and a last ``next_due`` that overflows ``u64``.
        """
        signer = self._require_signer()
        payer = signer.public_key if payer is None else payer
        if payer != signer.public_key:
            raise InvalidArgumentError("payer must be the signer's address")
        releaser = signer.public_key if releaser is None else releaser
        args = [
            sv.address("payer", payer),
            sv.address("payee", payee),
            sv.address("token", token),
            sv.positive_i128("amount", amount),
            sv.condition_ref(condition_ref),
            sv.address("releaser", releaser),
            sv.option(refund_after_seconds, lambda v: sv.u64("refund_after_seconds", v)),
            sv.u64("period_seconds", period_seconds),
            sv.u32("total_periods", total_periods),
            sv.u64("first_due", first_due),
        ]
        if period_seconds == 0 or total_periods == 0:
            raise InvalidArgumentError("period_seconds and total_periods must both be positive")
        if refund_after_seconds == 0:
            raise InvalidArgumentError(
                "refund_after_seconds must be positive: each period's refund_after is "
                "its funding time plus this window"
            )
        for name, address in (("payee", payee), ("releaser", releaser), ("payer", payer)):
            if address == self.contract_id:
                raise InvalidArgumentError(f"{name} must not be the escrow contract's address")
        if first_due + period_seconds * total_periods > _U64_MAX:
            raise InvalidArgumentError(
                "first_due + period_seconds * total_periods must fit in a u64"
            )
        response, value = self._invoke("create_schedule", args)
        return CreateScheduleResult(
            schedule_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def fund_next(self, schedule_id: int) -> FundNextResult:
        """Fund the next due period of a schedule and return the new escrow's id.

        Permissionless, as in the TypeScript SDK: the signer only pays the fee
        and needs no relationship to the schedule; the payer's allowance to the
        escrow contract is the authorization. One period is funded per call.
        Raises ``ScheduleTooEarlyError``, ``ScheduleCompleteError``,
        ``ScheduleCancelledError``, ``AllowanceExhaustedError`` (allowance too
        small or expired), ``PausedError`` or ``NotFoundError``. Never retried.
        """
        response, value = self._invoke("fund_next", [sv.u64("schedule_id", schedule_id)])
        return FundNextResult(
            escrow_id=sv.decode_u64(value),
            tx_hash=response.transaction_hash or "",
            ledger=response.ledger,
        )

    def cancel_schedule(self, schedule_id: int, *, payer: str | None = None) -> TxResult:
        """Cancel a schedule. The signer must be the schedule's payer.

        Period escrows already funded are unaffected, and the token allowance
        is not touched: shrink or revoke it with
        :meth:`approve_schedule_allowance` if no other schedule needs it.
        """
        payer = self._actor("payer", payer)
        return self._transact(
            "cancel_schedule", [sv.u64("schedule_id", schedule_id), sv.address("payer", payer)]
        )

    def get_schedule(self, schedule_id: int) -> RecurringSchedule:
        """A schedule's stored record. Raises ``NotFoundError`` for an unknown id."""
        return sv.decode_schedule(self._read("get_schedule", [sv.u64("schedule_id", schedule_id)]))

    def approve_schedule_allowance(
        self,
        token: str,
        amount: int | None,
        live_until_ledger: int,
        *,
        schedule_id: int | None = None,
    ) -> TxResult:
        """Grant this escrow contract a SEP-41 allowance over the signer's ``token``.

        Calls the token's ``approve(from=signer, spender=<this contract>,
        amount, live_until_ledger)``; :meth:`fund_next` pulls each period with
        ``transfer_from`` under it. With ``amount=None`` the amount defaults to
        the schedule's ``total_periods * amount`` and ``schedule_id`` is
        required (the schedule must use ``token``). ``amount=0`` revokes.

        The allowance is per payer, contract and token, not per schedule, and
        ``approve`` *replaces* the previous value: when several schedules share
        a token, pass the sum. ``live_until_ledger`` is a ledger *sequence*, not
        a timestamp; it must cover the last period's due time (see the README).
        """
        signer = self._require_signer()
        sv.address("token", token)
        if amount is None:
            if schedule_id is None:
                raise InvalidArgumentError("amount=None needs schedule_id to derive the default")
            schedule = self.get_schedule(schedule_id)
            if schedule.token != token:
                raise InvalidArgumentError(f"schedule {schedule_id} uses token {schedule.token}")
            amount = schedule.allowance_total
        _require_non_negative("amount", amount)
        args = [
            sv.address("from", signer.public_key),
            sv.address("spender", self.contract_id),
            sv.i128("amount", amount),
            sv.u32("live_until_ledger", live_until_ledger),
        ]
        response, _ = self._invoke("approve", args, contract_id=token)
        return TxResult(tx_hash=response.transaction_hash or "", ledger=response.ledger)

    # ── reads ──

    def get_status(self, escrow_id: int) -> EscrowStatus:
        """The escrow's status. Raises ``NotFoundError`` for an unknown id."""
        return sv.decode_status(self._read("get_status", [sv.u64("escrow_id", escrow_id)]))

    def get_unique_escrow(self, payer: str, condition_ref: str) -> int | None:
        """Return the id for a uniqueness-enabled (payer, condition_ref) pair.

        The index is scoped to the payer and survives escrow settlement. It
        returns ``None`` when no unique escrow has been created for the pair.
        Escrows created with ``unique_ref=False`` are not indexed.
        """
        value = self._read(
            "get_unique_escrow",
            [sv.address("payer", payer), sv.condition_ref(condition_ref)],
        )
        return sv.decode_option_u64(value)

    def get_escrow(self, escrow_id: int) -> Escrow:
        """The full escrow record. Raises ``NotFoundError`` for an unknown id."""
        return sv.decode_escrow(self._read("get_escrow", [sv.u64("escrow_id", escrow_id)]))

    def next_escrow_id(self) -> int:
        """The next id a creation call will assign (0 on an untouched contract)."""
        return sv.decode_u64(self._read("next_escrow_id", []))

    @overload
    def get_escrows(
        self, ids: Iterable[int], *, with_status: Literal[False] = False
    ) -> dict[int, Escrow | None]: ...

    @overload
    def get_escrows(
        self, ids: Iterable[int], *, with_status: Literal[True]
    ) -> dict[int, Escrow | EscrowStatus | None]: ...

    @overload
    def get_escrows(
        self, ids: Iterable[int], *, with_status: bool = False
    ) -> dict[int, Escrow | EscrowStatus | None]: ...

    def get_escrows(
        self, ids: Iterable[int], *, with_status: bool = False
    ) -> dict[int, Escrow | None] | dict[int, Escrow | EscrowStatus | None]:
        """Read many escrows in chunks of :data:`MAX_GET_ESCROWS` (24).

        Returns a dict keyed by escrow id in first-seen input order (duplicate
        ids are deduplicated before sending). Funded escrows map to their
        :class:`~docforum_escrow.types.Escrow` record; settled (reclaimed) and
        unknown ids map to ``None``.

        When ``with_status=True``, each id that returned ``None`` is looked up
        with :meth:`get_status`: settled ids map to their terminal
        :class:`~docforum_escrow.types.EscrowStatus`, while unknown ids
        (``NotFoundError``) remain ``None``.
        """
        if not isinstance(with_status, bool):
            raise InvalidArgumentError("with_status must be a bool")
        if isinstance(ids, (str, bytes)) or not isinstance(ids, Iterable):
            raise InvalidArgumentError("ids must be an iterable of u64 ints")

        unique_ids: list[int] = []
        seen: set[int] = set()
        for index, raw_id in enumerate(ids):
            sv.u64(f"ids[{index}]", raw_id)
            if raw_id not in seen:
                seen.add(raw_id)
                unique_ids.append(raw_id)

        if not unique_ids:
            return {}

        result: dict[int, Escrow | EscrowStatus | None] = {}
        for start in range(0, len(unique_ids), MAX_GET_ESCROWS):
            chunk = unique_ids[start : start + MAX_GET_ESCROWS]
            raw = self._read("get_escrows", [sv.u64_vec("ids", chunk)])
            records = sv.decode_option_escrow_list(raw)
            if len(records) != len(chunk):
                raise SimulationFailure(
                    f"get_escrows: expected {len(chunk)} results, got {len(records)}"
                )
            for escrow_id, record in zip(chunk, records, strict=True):
                result[escrow_id] = record

        if with_status:
            for escrow_id, value in result.items():
                if value is not None:
                    continue
                try:
                    result[escrow_id] = self.get_status(escrow_id)
                except NotFoundError:
                    result[escrow_id] = None

        return result

    def get_events(
        self,
        *,
        start_ledger: int | None = None,
        cursor: str | None = None,
        types: Sequence[str] | None = None,
        escrow_id: int | None = None,
        limit: int = 100,
    ) -> EventPage:
        """Fetch one page of contract-scoped, decoded Soroban events."""
        if (start_ledger is None) == (cursor is None):
            raise InvalidArgumentError("provide exactly one of start_ledger or cursor")
        if start_ledger is not None and (
            isinstance(start_ledger, bool) or not isinstance(start_ledger, int) or start_ledger < 1
        ):
            raise InvalidArgumentError("start_ledger must be a positive integer")
        if cursor is not None and (not isinstance(cursor, str) or not cursor.strip()):
            raise InvalidArgumentError("cursor must be a non-empty string")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise InvalidArgumentError("limit must be an integer between 1 and 1000")
        if escrow_id is not None:
            sv.u64("escrow_id", escrow_id)
        if types is not None and (
            isinstance(types, (str, bytes))
            or not isinstance(types, Sequence)
            or any(not isinstance(item, str) or not item for item in types)
        ):
            raise InvalidArgumentError("types must be a sequence of non-empty event type strings")
        filters = [EventFilter(type=EventFilterType.CONTRACT, contractIds=[self.contract_id])]
        try:
            response = self.server.get_events(
                start_ledger=start_ledger, cursor=cursor, filters=filters, limit=limit
            )
        except (BaseRequestError, SdkError) as exc:
            if re.search(
                r"cursor.{0,50}(older|retention|oldest)|(older|oldest).{0,50}"
                r"(cursor|ledger|retention)|start.?ledger.{0,50}(oldest|retention)",
                str(exc),
                re.IGNORECASE,
            ):
                raise EventCursorExpiredError(
                    "The event cursor or starting ledger is outside the RPC retention window."
                ) from exc
            raise to_escrow_error(exc) from exc
        decoded_items: list[EscrowEvent] = []
        for item in response.events:
            # The RPC query is already scoped to this contract. Some SDK
            # response versions omit contract_id or expose event type as an
            # enum rather than a plain string, so normalize only fields that
            # are present instead of dropping valid contract events.
            event_contract = getattr(item, "contract_id", None)
            if event_contract is not None and str(event_contract) != self.contract_id:
                continue
            event_kind = getattr(item, "event_type", getattr(item, "type", "contract"))
            event_kind = getattr(event_kind, "value", event_kind)
            if str(event_kind).lower().split(".")[-1] != "contract":
                continue
            decoded_items.append(decode_event(item))
        decoded = tuple(decoded_items)
        if types is not None:
            requested = set(types)
            decoded = tuple(e for e in decoded if e.type in requested or e.event_name in requested)
        if escrow_id is not None:
            decoded = tuple(e for e in decoded if e.escrow_id == escrow_id)
        return EventPage(events=decoded, next_cursor=response.cursor)

    def iter_events(
        self,
        *,
        start_ledger: int | None = None,
        cursor: str | None = None,
        types: Sequence[str] | None = None,
        escrow_id: int | None = None,
        limit: int = 100,
    ) -> Iterator[EscrowEvent]:
        """Yield matching events while following RPC cursors until exhausted."""
        if (start_ledger is None) == (cursor is None):
            raise InvalidArgumentError("provide exactly one of start_ledger or cursor")
        current_cursor, current_ledger = cursor, start_ledger
        seen_cursors: set[str] = set()
        while True:
            page = self.get_events(
                start_ledger=current_ledger,
                cursor=current_cursor,
                types=types,
                escrow_id=escrow_id,
                limit=limit,
            )
            yield from page.events
            next_cursor = page.next_cursor
            if not next_cursor or next_cursor in seen_cursors or next_cursor == current_cursor:
                break
            seen_cursors.add(next_cursor)
            current_cursor, current_ledger = next_cursor, None

    def get_pooled(self, escrow_id: int) -> PooledData:
        """A pooled escrow's funding target and deadlines.

        Raises ``NotPooledError`` when the id is not a pooled escrow or does
        not exist: the contract reports both with the same code.
        """
        return sv.decode_pooled(self._read("get_pooled", [sv.u64("escrow_id", escrow_id)]))

    def get_contribution(self, escrow_id: int, contributor: str) -> Contribution | None:
        """One contributor's record on a pooled escrow.

        ``None`` means the address never contributed. Raises ``NotFoundError``
        for an unknown id and ``NotPooledError`` for a non-pooled escrow.
        """
        return sv.decode_contribution(
            self._read(
                "get_contribution",
                [sv.u64("escrow_id", escrow_id), sv.address("contributor", contributor)],
            )
        )

    def get_vesting(self, escrow_id: int) -> VestingInfo:
        """Current schedule and vested/withdrawn/claimable amounts for a stream.

        Raises ``NotFoundError`` for an unknown id or ``NotStreamedError`` for
        a non-streamed escrow.
        """
        return sv.decode_vesting_info(self._read("get_vesting", [sv.u64("escrow_id", escrow_id)]))

    def version(self) -> str:
        """The contract's semantic version, e.g. ``"3.1.0"``.

        A deployment with no ``version()`` entry point raises
        :class:`~docforum_escrow.errors.VersionUnavailableError` instead of a
        generic simulation failure.
        """
        try:
            return sv.decode_string(self._read("version", []))
        except EscrowError as exc:
            if MISSING_FUNCTION_PATTERN.search(str(exc)):
                raise VersionUnavailableError(self.contract_id) from exc
            raise

    def is_paused(self) -> bool:
        """Whether the contract is paused; deposits and top-ups revert while it is."""
        return sv.decode_bool(self._read("is_paused", []))

    def get_pause_admin(self) -> str | None:
        """The address allowed to pause/unpause, or ``None`` if there is none."""
        return sv.decode_option_address(self._read("get_pause_admin", []))

    def get_allowed_tokens(self) -> list[str]:
        """The token allowlist. An empty list means any token is accepted."""
        return sv.decode_address_list(self._read("get_allowed_tokens", []))

    def solvency(self, token: str) -> SolvencyReport:
        """The contract's balance and liabilities for ``token``.

        ``solvent`` is ``balance >= liabilities``.
        """
        return sv.decode_solvency(self._read("solvency", [sv.address("token", token)]))

    def verify_contract_version(self) -> None:
        """Read ``version()`` and reject a missing or unsupported one.

        Unlike the lazy ``contract_version_check`` gate, calling this is an
        explicit request, so a deployment without ``version()`` is an error.
        """
        version = self._contract_version()
        if version is None:
            raise VersionUnavailableError(self.contract_id)
        if not is_supported_contract_version(version):
            raise UnsupportedContractVersionError(self.contract_id, version)

    # ── internals ──

    def _contract_version(self) -> str | None:
        """``version()``, or ``None`` when the deployment has no such function."""
        try:
            return self.version()
        except VersionUnavailableError:
            return None

    def _ensure_contract_version_checked(self) -> None:
        """Run the configured version gate once, before the first write.

        Mirrors ``ensureContractVersionChecked`` in ``sdk-go``: ``required``
        verifies and caches only a success; ``auto`` ignores a missing
        ``version()`` and any lookup failure (not cached, so the next write
        retries) but rejects an out-of-range version.
        """
        if self.contract_version_check == "off":
            return
        with self._version_lock:
            if self._version_checked:
                return
            if self.contract_version_check == "required":
                self.verify_contract_version()
                self._version_checked = True
                return
            try:
                version = self._contract_version()
            except EscrowError:
                return  # transient failure: don't cache, check again next write
            if version is not None and not is_supported_contract_version(version):
                raise UnsupportedContractVersionError(self.contract_id, version)
            self._version_checked = True

    def _require_signer(self) -> Keypair:
        if self.signer is None:
            raise SignerRequiredError("this call signs a transaction; pass signer= to EscrowClient")
        return self.signer

    def _actor(self, name: str, value: str | None) -> str:
        """The acting party's address: the signer, or an explicit match for it.

        This client signs as exactly one party, so naming anyone else raises
        before any request is made.
        """
        signer = self._require_signer()
        if value is None:
            return signer.public_key
        if value != signer.public_key:
            raise InvalidArgumentError(f"{name} must be the signer's address")
        return value

    @staticmethod
    def _require_secret_keypair(name: str, keypair: Keypair) -> None:
        if not isinstance(keypair, Keypair) or keypair.signing_key is None:
            raise InvalidArgumentError(f"{name} must be a Keypair with a secret key")

    def _transact(
        self,
        function: str,
        args: Sequence[xdr.SCVal],
        extra_signers: Sequence[Keypair] = (),
        source_signer: Keypair | None = None,
    ) -> TxResult:
        response, _ = self._invoke(function, args, extra_signers, source_signer=source_signer)
        return TxResult(tx_hash=response.transaction_hash or "", ledger=response.ledger)

    @staticmethod
    def _encode_batch(
        name: str, values: Sequence[Any], encode: Callable[[str, Any], xdr.SCVal]
    ) -> list[xdr.SCVal]:
        if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
            raise InvalidArgumentError(f"{name} must be a sequence")
        return [encode(f"{name}[{index}]", value) for index, value in enumerate(values)]

    def _invoke_chunk(
        self, function: str, source: xdr.SCVal, chunk: list[xdr.SCVal], completed: Sequence[Any]
    ) -> xdr.SCVal:
        try:
            _, value = self._invoke(function, [source, scval.to_vec(chunk)])
        except EscrowError as exc:
            if completed:
                raise BatchInterruptedError(function, list(completed), exc) from exc
            raise
        return value

    def _settle(self, function: str, escrow_id: int, caller: str | None) -> TxResult:
        caller = self._actor("caller", caller)
        return self._transact(
            function, [sv.u64("escrow_id", escrow_id), sv.address("caller", caller)]
        )

    def _settle_with_approvals(
        self, function: str, escrow_id: int, approvers: Sequence[Keypair]
    ) -> TxResult:
        self._require_signer()
        keys = self._approver_keypairs(approvers)
        escrow = self.get_escrow(escrow_id)
        if len(keys) < escrow.threshold:
            raise ThresholdNotMetError(
                f"{function}: {len(keys)} approvers supplied, but escrow {escrow_id} "
                f"needs {escrow.threshold} (ThresholdNotMet)"
            )
        for keypair in keys:
            if keypair.public_key not in escrow.releasers:
                raise InvalidArgumentError(
                    f"{keypair.public_key} is not a releaser of escrow {escrow_id}"
                )
        return self._transact(
            function,
            [
                sv.u64("escrow_id", escrow_id),
                sv.address_vec("approvers", [keypair.public_key for keypair in keys]),
            ],
            extra_signers=keys,
        )

    def _approver_keypairs(self, approvers: Sequence[Keypair]) -> list[Keypair]:
        if isinstance(approvers, (str, bytes)) or not isinstance(approvers, Sequence):
            raise InvalidArgumentError("approvers must be a sequence of Keypair objects")
        if not approvers:
            raise InvalidArgumentError("approvers must not be empty")
        keys: list[Keypair] = []
        seen: set[str] = set()
        for keypair in approvers:
            if not isinstance(keypair, Keypair) or keypair.signing_key is None:
                raise InvalidArgumentError("approvers must be Keypair objects with a secret key")
            if keypair.public_key in seen:
                raise InvalidArgumentError(f"duplicate approver: {keypair.public_key}")
            seen.add(keypair.public_key)
            keys.append(keypair)
        return keys

    def _releaser_set(self, releasers: Sequence[str], threshold: int) -> tuple[list[str], int]:
        """The client-side half of the contract's ``check_releaser_set``."""
        if isinstance(releasers, (str, bytes)) or not isinstance(releasers, Sequence):
            raise InvalidArgumentError("releasers must be a sequence of strkeys")
        if not 1 <= len(releasers) <= MAX_RELEASERS:
            raise InvalidArgumentError(
                f"releasers must contain between 1 and {MAX_RELEASERS} addresses"
            )
        checked: list[str] = []
        for index, value in enumerate(releasers):
            sv.address(f"releasers[{index}]", value)
            if value == self.contract_id:
                raise InvalidArgumentError(
                    "releasers must not include the escrow contract's own address"
                )
            if value in checked:
                raise InvalidArgumentError(f"releasers contains a duplicate: {value}")
            checked.append(value)
        if isinstance(threshold, bool) or not isinstance(threshold, int):
            raise InvalidArgumentError("threshold must be an int")
        if not 1 <= threshold <= len(checked):
            raise InvalidArgumentError("threshold must be between 1 and the number of releasers")
        return checked, threshold

    def _build(
        self,
        source: Account,
        function: str,
        args: Sequence[xdr.SCVal],
        contract_id: str | None = None,
    ) -> TransactionEnvelope:
        return (
            TransactionBuilder(source, self.network_passphrase, base_fee=self.base_fee)
            .append_invoke_contract_function_op(
                contract_id or self.contract_id, function, list(args)
            )
            .set_timeout(self.tx_timeout)
            .build()
        )

    def _read(self, function: str, args: Sequence[xdr.SCVal]) -> xdr.SCVal:
        source = self.signer.public_key if self.signer is not None else _READ_SOURCE
        tx = self._build(Account(source, 0), function, args)
        try:
            sim = self.server.simulate_transaction(tx)
        except (BaseRequestError, SdkError) as exc:
            raise to_escrow_error(exc) from exc
        if sim.error:
            raise to_escrow_error(sim.error)
        if not sim.results or sim.results[0].xdr is None:
            raise SimulationFailure(f"{function}: simulation returned no result")
        return xdr.SCVal.from_xdr(sim.results[0].xdr)

    def _invoke(
        self,
        function: str,
        args: Sequence[xdr.SCVal],
        extra_signers: Sequence[Keypair] = (),
        contract_id: str | None = None,
        source_signer: Keypair | None = None,
    ) -> tuple[GetTransactionResponse, xdr.SCVal]:
        signer = source_signer if source_signer is not None else self._require_signer()
        self._ensure_contract_version_checked()
        try:
            account = self.server.load_account(signer.public_key)
            prepared = self.server.prepare_transaction(
                self._build(account, function, args, contract_id)
            )
        except PrepareTransactionException as exc:
            detail = exc.simulate_transaction_response.error or exc.message
            raise to_escrow_error(detail, "simulation") from exc
        except EscrowError:
            raise
        except (BaseRequestError, SdkError) as exc:
            raise to_escrow_error(exc, "simulation") from exc

        self._sign_auth_entries(function, prepared, signer, extra_signers)

        prepared.sign(signer)
        try:
            sent = self.server.send_transaction(prepared)
        except (BaseRequestError, SdkError) as exc:
            raise to_escrow_error(exc, "submission") from exc
        if sent.status != SendTransactionStatus.PENDING:
            code = _contract_code(sent.diagnostic_events_xdr or [])
            if code is not None:
                raise contract_error(code)
            raise SubmissionFailure(
                f"{function}: send_transaction returned {sent.status.value}"
                + (f" ({sent.error_result_xdr})" if sent.error_result_xdr else "")
            )

        try:
            final = self.server.poll_transaction(sent.hash, max_attempts=self.poll_attempts)
        except (BaseRequestError, SdkError) as exc:
            raise to_escrow_error(exc, "submission") from exc
        if final.status == GetTransactionStatus.NOT_FOUND:
            raise RequestTimeoutError(
                f"{function}: transaction {sent.hash} not final after polling"
            )
        if final.status == GetTransactionStatus.FAILED:
            code = _contract_code(_failed_events(final))
            if code is not None:
                raise contract_error(code)
            raise SubmissionFailure(f"{function}: transaction {sent.hash} failed")
        return final, _return_value(final)

    def _sign_auth_entries(
        self,
        function: str,
        envelope: TransactionEnvelope,
        signer: Keypair,
        extra_signers: Sequence[Keypair],
    ) -> None:
        """Sign each address-credential auth entry, or refuse before sending.

        The envelope signer's own entry is rewritten to source-account
        credentials (the envelope signature satisfies it), so no key signs
        twice. Every other entry must belong to one of ``extra_signers``; an
        entry for an address this client has no key for fails closed before the
        envelope is signed or sent. As in the Go SDK, entries are signed after
        the one simulation that set the footprint and resource fee; signing an
        entry does not change either.
        """
        keypairs = {keypair.public_key: keypair for keypair in (signer, *extra_signers)}
        pending: list[tuple[xdr.SorobanAuthorizationEntry, Keypair]] = []
        for op in envelope.transaction.operations:
            entries = getattr(op, "auth", None) or []
            for index, entry in enumerate(entries):
                creds = entry.credentials
                if creds.type == xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT:
                    continue
                address = _credential_address(creds)
                if address is None:
                    raise UnsupportedAuthorizationError(
                        f"{function}: unsupported authorization credentials {creds.type}"
                    )
                if address == signer.public_key:
                    entries[index] = xdr.SorobanAuthorizationEntry(
                        credentials=xdr.SorobanCredentials(
                            xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT
                        ),
                        root_invocation=entry.root_invocation,
                    )
                    continue
                keypair = keypairs.get(address)
                if keypair is None:
                    raise UnsupportedAuthorizationError(
                        f"{function} needs a separate authorization from {address}, "
                        "which this client has no key for"
                    )
                pending.append((entry, keypair))

        if not pending:
            return
        try:
            latest = self.server.get_latest_ledger().sequence
        except (BaseRequestError, SdkError) as exc:
            raise to_escrow_error(exc) from exc
        expiration = latest + self.approval_expiration_ledgers
        for entry, keypair in pending:
            entry.credentials = authorize_entry(
                entry, keypair, expiration, self.network_passphrase
            ).credentials


def _require_non_negative(name: str, value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise InvalidArgumentError(f"{name} must be an int, got {type(value).__name__}")
    if value < 0:
        raise InvalidArgumentError(f"{name} must not be negative")
    return value


def _credential_address(creds: xdr.SorobanCredentials) -> str | None:
    """The address of an address-credential auth entry, if it has one."""
    for attr in ("address", "address_v2", "address_with_delegates"):
        inner = getattr(creds, attr, None)
        if inner is not None:
            target = getattr(inner, "address", None) or getattr(
                getattr(inner, "address_credentials", None), "address", None
            )
            return Address.from_xdr_sc_address(target).address if target is not None else None
    return None


def _return_value(response: GetTransactionResponse) -> xdr.SCVal:
    if not response.result_meta_xdr:
        raise SubmissionFailure("transaction succeeded but carried no result meta")
    meta = xdr.TransactionMeta.from_xdr(response.result_meta_xdr)
    body = meta.v4 or meta.v3
    if body is None or body.soroban_meta is None or body.soroban_meta.return_value is None:
        raise SubmissionFailure("transaction meta has no Soroban return value")
    return body.soroban_meta.return_value


def _failed_events(response: GetTransactionResponse) -> list[str]:
    events = list(response.diagnostic_events_xdr or [])
    if response.result_meta_xdr:
        try:
            meta = xdr.TransactionMeta.from_xdr(response.result_meta_xdr)
            if meta.v4 is not None:
                events += [e.to_xdr() for e in meta.v4.diagnostic_events]
            elif meta.v3 is not None and meta.v3.soroban_meta is not None:
                events += [e.to_xdr() for e in meta.v3.soroban_meta.diagnostic_events]
        except Exception:  # best effort: fall back to SubmissionFailure
            pass
    return events


def _contract_code(events_xdr: Iterable[str]) -> int | None:
    """The first ``Error(Contract, #n)`` carried in diagnostic events."""
    for raw in events_xdr:
        try:
            event = xdr.DiagnosticEvent.from_xdr(raw).event
        except Exception:
            continue
        body = event.body.v0
        if body is None:
            continue
        for value in [*body.topics, body.data]:
            code = _find_error(value)
            if code is not None:
                return code
    return None


def _find_error(value: xdr.SCVal) -> int | None:
    if value.type == xdr.SCValType.SCV_ERROR and value.error is not None:
        if (
            value.error.type == xdr.SCErrorType.SCE_CONTRACT
            and value.error.contract_code is not None
        ):
            return value.error.contract_code.uint32
        return None
    if value.type == xdr.SCValType.SCV_VEC and value.vec is not None:
        for item in value.vec.sc_vec:
            code = _find_error(item)
            if code is not None:
                return code
    return None
