"""Python client for the docforum-escrow Soroban contract (testnet only).

>>> from stellar_sdk import Keypair
>>> from docforum_escrow import EscrowClient
>>> client = EscrowClient("C...", signer=Keypair.from_secret("S..."))  # doctest: +SKIP
>>> created = client.create_escrow(payee="G...", token="C...", amount=10_000_000,
...                                condition_ref="order-42")  # doctest: +SKIP
>>> client.get_status(created.escrow_id)  # doctest: +SKIP
<EscrowStatus.FUNDED: 'Funded'>
"""

from .client import (
    MAX_BATCH_SIZE,
    MAX_GET_ESCROWS,
    MAX_SETTLE_OPS,
    TESTNET_PASSPHRASE,
    TESTNET_RPC_URL,
    EscrowClient,
)
from .contract_version import SUPPORTED_CONTRACT_VERSION_MAX, SUPPORTED_CONTRACT_VERSION_MIN
from .errors import *  # noqa: F403 - the error classes are part of the public API
from .errors import __all__ as _errors_all
from .events import EscrowEvent, EventPage
from .types import (
    Contribution,
    CreateEscrowResult,
    CreateItem,
    CreateScheduleResult,
    Escrow,
    EscrowStatus,
    FundNextResult,
    PayeeShare,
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

__version__ = "0.5.0"

__all__ = [
    "EscrowClient",
    "EscrowEvent",
    "EventPage",
    "MAX_BATCH_SIZE",
    "MAX_GET_ESCROWS",
    "MAX_SETTLE_OPS",
    "TESTNET_RPC_URL",
    "TESTNET_PASSPHRASE",
    "Contribution",
    "CreateEscrowResult",
    "CreateItem",
    "CreateScheduleResult",
    "Escrow",
    "EscrowStatus",
    "FundNextResult",
    "PayeeShare",
    "PooledData",
    "RecurringSchedule",
    "SettleAction",
    "SettleOutcome",
    "SolvencyReport",
    "SUPPORTED_CONTRACT_VERSION_MIN",
    "SUPPORTED_CONTRACT_VERSION_MAX",
    "TxResult",
    "VestingInfo",
    "VestingSchedule",
    "WithdrawResult",
    "__version__",
    *_errors_all,
]
