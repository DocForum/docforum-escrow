from __future__ import annotations

import json
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from stellar_sdk import Address, Keypair, Network, StrKey, scval, xdr
from stellar_sdk.soroban_rpc import GetTransactionStatus, SendTransactionStatus

import docforum_escrow as escrow
from docforum_escrow import EscrowClient, EscrowStatus

from .conftest import CONTRACT_ID, TOKEN_ID, FakeServer, contract_error_event

REPO = Path(__file__).resolve().parents[2]
SPEC = {f["name"]: f for f in json.loads((REPO / "contract-spec.json").read_text())["functions"]}

# Rust type in contract-spec.json -> SCVal type the client must send (Some/required).
RUST_TO_SCV = {
    "Address": xdr.SCValType.SCV_ADDRESS,
    "i128": xdr.SCValType.SCV_I128,
    "u64": xdr.SCValType.SCV_U64,
    "u32": xdr.SCValType.SCV_U32,
    "bool": xdr.SCValType.SCV_BOOL,
    "String": xdr.SCValType.SCV_STRING,
    "Vec<Address>": xdr.SCValType.SCV_VEC,
    "VestingSchedule": xdr.SCValType.SCV_MAP,
    "Vec<u64>": xdr.SCValType.SCV_VEC,
    "Vec<CreateItem>": xdr.SCValType.SCV_VEC,
}


def spec_args(function: str) -> list[tuple[str, str]]:
    args = []
    for part in SPEC[function]["args"].split(","):
        part = part.strip()
        if not part or part.startswith("env:"):
            continue
        name, rust = (s.strip() for s in part.split(":", 1))
        args.append((name, rust))
    return args


def invoked(server: FakeServer, step: str = "prepare") -> tuple[str, list[xdr.SCVal]]:
    tx = next(tx for kind, tx in server.calls if kind == step)
    op = tx.transaction.operations[0]
    invoke = op.host_function.invoke_contract
    assert Address.from_xdr_sc_address(invoke.contract_address).address == CONTRACT_ID
    return invoke.function_name.sc_symbol.decode(), list(invoke.args)


def assert_matches_spec(function: str, args: list[xdr.SCVal]) -> None:
    expected = spec_args(function)
    assert len(args) == len(expected), f"{function} arity differs from contract-spec.json"
    for (name, rust), value in zip(expected, args, strict=True):
        optional = rust.startswith("Option<")
        inner = rust[len("Option<") : -1] if optional else rust
        if optional and value.type == xdr.SCValType.SCV_VOID:
            continue
        assert value.type == RUST_TO_SCV[inner], f"{function}.{name}: {value.type} for {rust}"


def client(server: FakeServer, signer: Keypair | None = None) -> EscrowClient:
    return EscrowClient(CONTRACT_ID, signer=signer, server=server)


# ── construction ──


def test_rejects_the_public_network() -> None:
    with pytest.raises(escrow.NetworkMismatchError):
        EscrowClient(CONTRACT_ID, network_passphrase=Network.PUBLIC_NETWORK_PASSPHRASE)


@pytest.mark.parametrize("bad", ["", "GABC", Keypair.random().public_key])
def test_rejects_a_bad_contract_id(bad: str) -> None:
    with pytest.raises(escrow.InvalidArgumentError):
        EscrowClient(bad, server=FakeServer())


def test_rejects_a_public_only_keypair(keypair: Keypair) -> None:
    with pytest.raises(escrow.InvalidArgumentError):
        EscrowClient(CONTRACT_ID, signer=Keypair.from_public_key(keypair.public_key))


def test_check_network() -> None:
    client(FakeServer()).check_network()
    with pytest.raises(escrow.NetworkMismatchError):
        client(FakeServer(passphrase="Standalone Network ; February 2017")).check_network()


def test_writes_need_a_signer() -> None:
    server = FakeServer()
    with pytest.raises(escrow.SignerRequiredError):
        client(server).release(1)
    assert server.calls == []


# ── create_escrow ──


def test_create_escrow_sends_the_spec_arguments_and_returns_the_id(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(42))
    payee = Keypair.random().public_key
    result = client(server, keypair).create_escrow(
        payee=payee,
        token=TOKEN_ID,
        amount=2**70,
        condition_ref="order-42",
        refund_after=1_900_000_000,
        fee_recipient=Keypair.random().public_key,
        fee_bps=250,
    )
    assert result.escrow_id == 42
    assert result.tx_hash == "ab" * 32
    assert result.ledger == 123

    function, args = invoked(server)
    assert function == "create_escrow"
    assert_matches_spec("create_escrow", args)
    assert scval.from_address(args[0]).address == keypair.public_key  # payer
    assert scval.from_address(args[1]).address == payee
    assert scval.from_int128(args[3]) == 2**70
    assert scval.from_address(args[5]).address == keypair.public_key  # releaser default
    assert scval.from_uint64(args[6]) == 1_900_000_000  # refund_after
    assert scval.from_bool(args[7]) is False  # notify_payee
    assert args[8].type == xdr.SCValType.SCV_VOID  # refund_to
    assert scval.from_uint32(args[10]) == 250  # fee_bps

    kinds = [kind for kind, _ in server.calls]
    assert kinds == ["load_account", "prepare", "send", "poll"]
    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1


def test_create_escrow_unique_ref_routes_to_uniqueness_entry_point(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(43))
    client(server, keypair).create_escrow(
        payee=Keypair.random().public_key,
        token=TOKEN_ID,
        amount=10,
        condition_ref="retry-42",
        unique_ref=True,
    )
    function, args = invoked(server)
    assert function == "create_escrow_with_uniqueness"
    assert_matches_spec(function, args)
    assert scval.from_bool(args[-1]) is True


def test_create_escrow_release_not_before_routes_to_time_locked_entry_point(
    keypair: Keypair,
) -> None:
    server = FakeServer(return_value=scval.to_uint64(44))
    deadline = 1_900_000_000
    client(server, keypair).create_escrow(
        payee=Keypair.random().public_key,
        token=TOKEN_ID,
        amount=10,
        condition_ref="scheduled-42",
        release_not_before=deadline,
    )
    function, args = invoked(server)
    assert function == "create_escrow_release_time"
    assert_matches_spec(function, args)
    assert scval.from_uint64(args[9]) == deadline


def test_create_escrow_keeps_default_entry_point_and_argument_list(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(45))
    client(server, keypair).create_escrow(
        payee=Keypair.random().public_key,
        token=TOKEN_ID,
        amount=10,
        condition_ref="legacy-default",
    )
    function, args = invoked(server)
    assert function == "create_escrow"
    assert_matches_spec(function, args)
    assert len(args) == len(spec_args("create_escrow"))


@pytest.mark.parametrize(
    "overrides",
    [
        {"unique_ref": True, "release_not_before": 1_900_000_000},
        {"unique_ref": "yes"},
        {"release_not_before": True},
        {"release_not_before": -1},
        {"release_not_before": 1_900_000_002, "refund_after": 1_900_000_001},
    ],
)
def test_create_escrow_rejects_unsupported_options_before_request(
    keypair: Keypair, overrides: dict[str, Any]
) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_escrow(
            payee=Keypair.random().public_key,
            token=TOKEN_ID,
            amount=10,
            condition_ref="invalid-options",
            **overrides,
        )
    assert server.calls == []


def test_get_unique_escrow_decodes_id_and_uses_supplied_pair(keypair: Keypair) -> None:
    server = FakeServer(read_result=scval.to_uint64(42))
    reader = client(server)
    assert reader.get_unique_escrow(keypair.public_key, "retry-42") == 42
    tx = next(tx for kind, tx in server.calls if kind == "simulate")
    invoke = tx.transaction.operations[0].host_function.invoke_contract
    assert invoke.function_name.sc_symbol.decode() == "get_unique_escrow"
    assert Address.from_xdr_sc_address(invoke.args[0].address).address == keypair.public_key
    assert scval.to_native(invoke.args[1]) == "retry-42"


def test_get_unique_escrow_returns_none_when_not_indexed(keypair: Keypair) -> None:
    server = FakeServer(read_result=scval.to_void())
    assert client(server).get_unique_escrow(keypair.public_key, "not-created") is None


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        (22, escrow.InvalidReleaseNotBeforeError),
        (60, escrow.DuplicateConditionRefError),
    ],
)
def test_new_creation_contract_errors_are_typed(
    keypair: Keypair, code: int, expected: type[Exception]
) -> None:
    server = FakeServer(prepare_error=f"HostError: Error(Contract, #{code})")
    options = {"unique_ref": True} if code == 60 else {"release_not_before": 1_900_000_000}
    with pytest.raises(expected) as info:
        client(server, keypair).create_escrow(
            payee=Keypair.random().public_key,
            token=TOKEN_ID,
            amount=10,
            condition_ref="typed-contract-error",
            **options,
        )
    assert info.value.code == code


def test_create_escrow_optional_arguments_are_void(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(1))
    client(server, keypair).create_escrow(
        payee=Keypair.random().public_key, token=TOKEN_ID, amount=1, condition_ref="x"
    )
    _, args = invoked(server)
    assert_matches_spec("create_escrow", args)
    for index in (6, 8, 9, 10):  # refund_after, refund_to, fee_recipient, fee_bps
        assert args[index].type == xdr.SCValType.SCV_VOID


@pytest.mark.parametrize(
    "overrides",
    [
        {"amount": 0},
        {"amount": 2**127},
        {"condition_ref": "x" * 65},
        {"payee": "not-an-address"},
        {"payer": Keypair.random().public_key},
        {"fee_bps": 100},
        {"refund_after": -1},
    ],
)
def test_create_escrow_validates_before_any_request(keypair: Keypair, overrides: dict) -> None:
    server = FakeServer()
    kwargs = {
        "payee": Keypair.random().public_key,
        "token": TOKEN_ID,
        "amount": 10,
        "condition_ref": "x",
        **overrides,
    }
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_escrow(**kwargs)
    assert server.calls == []


def test_simulation_contract_error_is_typed_and_nothing_is_sent(keypair: Keypair) -> None:
    server = FakeServer(prepare_error="HostError: Error(Contract, #8)\n\nEvent log...")
    with pytest.raises(escrow.DisallowedTokenError) as info:
        client(server, keypair).create_escrow(
            payee=Keypair.random().public_key, token=TOKEN_ID, amount=5, condition_ref="x"
        )
    assert info.value.code == 8
    assert "send" not in [kind for kind, _ in server.calls]


def test_simulation_failure_without_a_code(keypair: Keypair) -> None:
    server = FakeServer(prepare_error="HostError: Error(WasmVm, InvalidAction)")
    with pytest.raises(escrow.SimulationFailure):
        client(server, keypair).release(1)


def foreign_auth_entry(address: str, function: str) -> xdr.SorobanAuthorizationEntry:
    """An address-credential auth entry, as simulation returns for another party."""
    return xdr.SorobanAuthorizationEntry(
        credentials=xdr.SorobanCredentials(
            xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS,
            address=xdr.SorobanAddressCredentials(
                address=Address(address).to_xdr_sc_address(),
                nonce=xdr.Int64(1),
                signature_expiration_ledger=xdr.Uint32(0),
                signature=scval.to_void(),
            ),
        ),
        root_invocation=xdr.SorobanAuthorizedInvocation(
            function=xdr.SorobanAuthorizedFunction(
                xdr.SorobanAuthorizedFunctionType.SOROBAN_AUTHORIZED_FUNCTION_TYPE_CONTRACT_FN,
                contract_fn=xdr.InvokeContractArgs(
                    contract_address=Address(CONTRACT_ID).to_xdr_sc_address(),
                    function_name=xdr.SCSymbol(function.encode()),
                    args=[],
                ),
            ),
            sub_invocations=[],
        ),
    )


def test_foreign_authorization_is_refused_before_signing(keypair: Keypair) -> None:
    payee = Keypair.random().public_key
    server = FakeServer(add_auth=foreign_auth_entry(payee, "create_escrow"))
    with pytest.raises(escrow.UnsupportedAuthorizationError, match=payee):
        client(server, keypair).create_escrow(
            payee=payee, token=TOKEN_ID, amount=5, condition_ref="x", notify_payee=True
        )
    assert "send" not in [kind for kind, _ in server.calls]


# ── release / refund ──


@pytest.mark.parametrize("function", ["release", "refund"])
def test_settle_sends_the_spec_arguments(keypair: Keypair, function: str) -> None:
    server = FakeServer()
    result = getattr(client(server, keypair), function)(7)
    assert result.tx_hash == "ab" * 32
    name, args = invoked(server)
    assert name == function
    assert_matches_spec(function, args)
    assert scval.from_uint64(args[0]) == 7
    assert scval.from_address(args[1]).address == keypair.public_key


@pytest.mark.parametrize("function", ["release", "refund"])
def test_settle_caller_must_be_the_signer(keypair: Keypair, function: str) -> None:
    with pytest.raises(escrow.InvalidArgumentError):
        getattr(client(FakeServer(), keypair), function)(7, caller=Keypair.random().public_key)


def test_failed_transaction_maps_the_diagnostic_contract_code(keypair: Keypair) -> None:
    server = FakeServer(
        final_status=GetTransactionStatus.FAILED, failed_events=[contract_error_event(4)]
    )
    with pytest.raises(escrow.NotFundedError):
        client(server, keypair).release(7)


def test_failed_transaction_without_a_code(keypair: Keypair) -> None:
    server = FakeServer(final_status=GetTransactionStatus.FAILED)
    with pytest.raises(escrow.SubmissionFailure):
        client(server, keypair).refund(7)


def test_send_error_maps_the_diagnostic_contract_code(keypair: Keypair) -> None:
    server = FakeServer(
        send_status=SendTransactionStatus.ERROR, send_events=[contract_error_event(3)]
    )
    with pytest.raises(escrow.UnauthorizedError):
        client(server, keypair).release(7)
    assert "poll" not in [kind for kind, _ in server.calls]


def test_send_try_again_later(keypair: Keypair) -> None:
    server = FakeServer(send_status=SendTransactionStatus.TRY_AGAIN_LATER)
    with pytest.raises(escrow.SubmissionFailure, match="TRY_AGAIN_LATER"):
        client(server, keypair).release(7)


def test_poll_timeout(keypair: Keypair) -> None:
    server = FakeServer(final_status=GetTransactionStatus.NOT_FOUND)
    with pytest.raises(escrow.RequestTimeoutError):
        client(server, keypair).release(7)


# ── reads ──


def test_get_status_without_a_signer() -> None:
    server = FakeServer(read_result=scval.to_vec([scval.to_symbol("Refunded")]))
    assert client(server).get_status(3) is EscrowStatus.REFUNDED
    name, args = invoked(server, "simulate")
    assert name == "get_status"
    assert_matches_spec("get_status", args)
    tx = server.calls[0][1]
    assert tx.transaction.source.account_id.startswith("GAAAA")
    assert tx.signatures == []


def test_get_escrow_unknown_id_is_not_found() -> None:
    server = FakeServer(read_error="HostError: Error(Contract, #1)")
    with pytest.raises(escrow.NotFoundError):
        client(server).get_escrow(999)
    _, args = invoked(server, "simulate")
    assert_matches_spec("get_escrow", args)


def test_get_escrow_decodes(keypair: Keypair) -> None:
    payee = Keypair.random().public_key
    record = scval.to_map(
        {
            scval.to_symbol("payer"): scval.to_address(keypair.public_key),
            scval.to_symbol("payee"): scval.to_address(payee),
            scval.to_symbol("token"): scval.to_address(TOKEN_ID),
            scval.to_symbol("amount"): scval.to_int128(10_000_000),
            scval.to_symbol("condition_ref"): scval.to_string("order-42"),
            scval.to_symbol("status"): scval.to_vec([scval.to_symbol("Funded")]),
            scval.to_symbol("releasers"): scval.to_vec([scval.to_address(keypair.public_key)]),
            scval.to_symbol("threshold"): scval.to_uint32(1),
            scval.to_symbol("refund_after"): scval.to_void(),
        }
    )
    got = client(FakeServer(read_result=record), keypair).get_escrow(1)
    assert got.amount == 10_000_000
    assert got.releasers == (keypair.public_key,)
    assert got.status is EscrowStatus.FUNDED


def test_read_with_no_result_is_a_simulation_failure() -> None:
    with pytest.raises(escrow.SimulationFailure):
        client(FakeServer()).get_status(1)


# ── single-party amendments (issue #471) ──
#
# Each call is authorized by exactly one party, the signer. Arguments are
# checked against contract-spec.json; actor rules mirror each function's
# require_auth (create.rs::accept, release_refund.rs::cancel, top_up,
# payee_transfer.rs::transfer_payee).

NEW_PAYEE = Keypair.random().public_key


def amendment_calls(signer: str) -> list[tuple[str, Any, list[Any]]]:
    """(function, call, expected decoded args) for every new state-changing method."""
    return [
        ("accept", lambda c: c.accept(7), [7, signer]),
        ("cancel", lambda c: c.cancel(7), [7, signer]),
        ("top_up", lambda c: c.top_up(7, 2**70), [7, signer, 2**70]),
        ("transfer_payee", lambda c: c.transfer_payee(7, NEW_PAYEE), [7, signer, NEW_PAYEE]),
    ]


def decode(value: xdr.SCVal) -> Any:
    if value.type == xdr.SCValType.SCV_ADDRESS:
        return scval.from_address(value).address
    if value.type == xdr.SCValType.SCV_U64:
        return scval.from_uint64(value)
    if value.type == xdr.SCValType.SCV_I128:
        return scval.from_int128(value)
    raise AssertionError(f"unexpected {value.type}")


@pytest.mark.parametrize("index", range(4))
def test_amendments_send_the_spec_arguments(keypair: Keypair, index: int) -> None:
    function, call, expected = amendment_calls(keypair.public_key)[index]
    server = FakeServer()
    result = call(client(server, keypair))
    assert result == escrow.TxResult(tx_hash="ab" * 32, ledger=123)
    name, args = invoked(server)
    assert name == function
    assert_matches_spec(function, args)
    assert [decode(arg) for arg in args] == expected
    assert [kind for kind, _ in server.calls] == ["load_account", "prepare", "send", "poll"]


@pytest.mark.parametrize(
    ("call", "actor"),
    [
        (lambda c, other: c.accept(7, payee=other), "payee"),
        (lambda c, other: c.cancel(7, payer=other), "payer"),
        (lambda c, other: c.top_up(7, 5, payer=other), "payer"),
        (lambda c, other: c.transfer_payee(7, NEW_PAYEE, current_payee=other), "current_payee"),
        (
            lambda c, other: c.create_escrow_with_acceptance(
                payee=NEW_PAYEE, token=TOKEN_ID, amount=5, condition_ref="x", payer=other
            ),
            "payer",
        ),
    ],
)
def test_amendments_reject_an_actor_other_than_the_signer(
    keypair: Keypair, call: Any, actor: str
) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match=actor):
        call(client(server, keypair), Keypair.random().public_key)
    assert server.calls == []


def test_amendments_accept_the_signer_named_explicitly(keypair: Keypair) -> None:
    me = keypair.public_key
    server = FakeServer()
    c = client(server, keypair)
    c.accept(1, payee=me)
    c.cancel(1, payer=me)
    c.top_up(1, 1, payer=me)
    c.transfer_payee(1, NEW_PAYEE, current_payee=me)
    assert [kind for kind, _ in server.calls].count("send") == 4


@pytest.mark.parametrize(
    "call",
    [
        lambda c: c.accept(1),
        lambda c: c.cancel(1),
        lambda c: c.top_up(1, 1),
        lambda c: c.transfer_payee(1, NEW_PAYEE),
        lambda c: c.create_escrow_with_acceptance(
            payee=NEW_PAYEE, token=TOKEN_ID, amount=1, condition_ref="x"
        ),
    ],
)
def test_amendments_need_a_signer(call: Any) -> None:
    server = FakeServer()
    with pytest.raises(escrow.SignerRequiredError):
        call(client(server))
    assert server.calls == []


@pytest.mark.parametrize("amount", [0, -1, 2**127, True, 1.5])
def test_top_up_validates_the_amount_before_any_request(keypair: Keypair, amount: Any) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).top_up(7, amount)
    assert server.calls == []


def test_transfer_payee_rejects_the_contract_as_new_payee(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="new_payee"):
        client(server, keypair).transfer_payee(7, CONTRACT_ID)
    assert server.calls == []


def test_transfer_payee_rejects_an_invalid_new_payee(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).transfer_payee(7, "not-an-address")
    assert server.calls == []


@pytest.mark.parametrize(
    ("call", "code", "error"),
    [
        (lambda c: c.accept(7), 19, escrow.AcceptanceNotConfiguredError),
        (lambda c: c.accept(7), 20, escrow.AlreadyAcceptedError),
        (lambda c: c.accept(7), 3, escrow.UnauthorizedError),
        (lambda c: c.cancel(7), 19, escrow.AcceptanceNotConfiguredError),
        (lambda c: c.cancel(7), 20, escrow.AlreadyAcceptedError),
        (lambda c: c.cancel(7), 4, escrow.NotFundedError),
        (lambda c: c.top_up(7, 5), 38, escrow.PausedError),
        (lambda c: c.top_up(7, 5), 33, escrow.NotSupportedForPooledError),
        (lambda c: c.top_up(7, 5), 51, escrow.StreamTopUpUnsupportedError),
        (lambda c: c.transfer_payee(7, NEW_PAYEE), 37, escrow.InvalidNewPayeeError),
        (
            lambda c: c.create_escrow_with_acceptance(
                payee=NEW_PAYEE, token=TOKEN_ID, amount=5, condition_ref="x"
            ),
            38,
            escrow.PausedError,
        ),
    ],
)
def test_amendment_contract_errors_are_typed_and_nothing_is_sent(
    keypair: Keypair, call: Any, code: int, error: type[escrow.ContractError]
) -> None:
    server = FakeServer(prepare_error=f"HostError: Error(Contract, #{code})\n\nEvent log...")
    with pytest.raises(error) as info:
        call(client(server, keypair))
    assert info.value.code == code
    assert "send" not in [kind for kind, _ in server.calls]


def test_amendment_failure_after_submission_is_typed(keypair: Keypair) -> None:
    server = FakeServer(
        final_status=GetTransactionStatus.FAILED, failed_events=[contract_error_event(20)]
    )
    with pytest.raises(escrow.AlreadyAcceptedError):
        client(server, keypair).accept(7)


def test_create_escrow_with_acceptance_sends_the_spec_arguments(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(77))
    refund_to = Keypair.random().public_key
    result = client(server, keypair).create_escrow_with_acceptance(
        payee=NEW_PAYEE,
        token=TOKEN_ID,
        amount=2**70,
        condition_ref="order-77",
        refund_after=1_900_000_000,
        refund_to=refund_to,
    )
    assert result == escrow.CreateEscrowResult(escrow_id=77, tx_hash="ab" * 32, ledger=123)

    function, args = invoked(server)
    assert function == "create_escrow_with_acceptance"
    assert_matches_spec("create_escrow_with_acceptance", args)
    assert scval.from_address(args[0]).address == keypair.public_key  # payer
    assert scval.from_address(args[1]).address == NEW_PAYEE
    assert scval.from_address(args[2]).address == TOKEN_ID
    assert scval.from_int128(args[3]) == 2**70
    assert scval.from_string(args[4]) == b"order-77"
    assert scval.from_address(args[5]).address == keypair.public_key  # releaser default
    assert scval.from_uint64(args[6]) == 1_900_000_000
    assert scval.from_bool(args[7]) is True  # requires_acceptance
    assert scval.from_address(args[8]).address == refund_to


def test_create_escrow_with_acceptance_optional_arguments_are_void(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(1))
    client(server, keypair).create_escrow_with_acceptance(
        payee=NEW_PAYEE, token=TOKEN_ID, amount=1, condition_ref="x", releaser=NEW_PAYEE
    )
    _, args = invoked(server)
    assert_matches_spec("create_escrow_with_acceptance", args)
    assert scval.from_address(args[5]).address == NEW_PAYEE  # explicit releaser
    assert args[6].type == xdr.SCValType.SCV_VOID  # refund_after
    assert args[8].type == xdr.SCValType.SCV_VOID  # refund_to


@pytest.mark.parametrize(
    "overrides",
    [
        {"amount": 0},
        {"condition_ref": "é" * 33},  # 33 characters but 66 UTF-8 bytes
        {"payee": "not-an-address"},
        {"refund_after": -1},
        {"requires_acceptance": 1},
    ],
)
def test_create_escrow_with_acceptance_validates_before_any_request(
    keypair: Keypair, overrides: dict[str, Any]
) -> None:
    server = FakeServer()
    kwargs: dict[str, Any] = {
        "payee": NEW_PAYEE,
        "token": TOKEN_ID,
        "amount": 10,
        "condition_ref": "x",
        **overrides,
    }
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_escrow_with_acceptance(**kwargs)
    assert server.calls == []


@pytest.mark.parametrize(
    ("function", "call"),
    [
        (
            "create_escrow_with_acceptance",
            lambda c: c.create_escrow_with_acceptance(
                payee=NEW_PAYEE, token=TOKEN_ID, amount=5, condition_ref="x"
            ),
        ),
        ("transfer_payee", lambda c: c.transfer_payee(7, NEW_PAYEE)),
        ("top_up", lambda c: c.top_up(7, 5)),
    ],
)
def test_amendments_refuse_a_foreign_authorization(
    keypair: Keypair, function: str, call: Any
) -> None:
    # create_escrow_with_acceptance has no notify_payee argument (see
    # contract-spec.json), so the payee is never asked to sign at creation; a
    # simulation that still wants another party's signature is refused.
    other = Keypair.random().public_key
    server = FakeServer(add_auth=foreign_auth_entry(other, function))
    with pytest.raises(escrow.UnsupportedAuthorizationError, match=other):
        call(client(server, keypair))
    assert "send" not in [kind for kind, _ in server.calls]


def test_every_wrapped_write_is_in_the_spec() -> None:
    for function in (
        "create_escrow",
        "create_escrow_with_acceptance",
        "create_escrow_with_releasers",
        "accept",
        "cancel",
        "top_up",
        "transfer_payee",
        "release",
        "refund",
        "release_with_approvals",
        "refund_with_approvals",
        "create_pooled_escrow",
        "create_pooled_release_deadline",
        "create_pooled_quorum_escrow",
        "contribute",
        "claim_refund",
        "close_failed_round",
    ):
        assert function in SPEC, function


# ── M-of-N quorum escrows (issue #472) ──
#
# Quorum creation mirrors check_releaser_set (internal.rs), and settlement
# signs one auth entry per supplied approver. Everything that can be checked
# client-side is checked before a request is sent; an auth entry for an
# address with no supplied key is refused before the envelope is signed.

RELEASERS = [Keypair.random() for _ in range(3)]


def escrow_record(payer: Keypair, releasers: list[Keypair], threshold: int) -> xdr.SCVal:
    return scval.to_map(
        {
            scval.to_symbol("payer"): scval.to_address(payer.public_key),
            scval.to_symbol("payee"): scval.to_address(RELEASERS[0].public_key),
            scval.to_symbol("token"): scval.to_address(TOKEN_ID),
            scval.to_symbol("amount"): scval.to_int128(300),
            scval.to_symbol("condition_ref"): scval.to_string("quorum"),
            scval.to_symbol("status"): scval.to_vec([scval.to_symbol("Funded")]),
            scval.to_symbol("releasers"): scval.to_vec(
                [scval.to_address(keypair.public_key) for keypair in releasers]
            ),
            scval.to_symbol("threshold"): scval.to_uint32(threshold),
        }
    )


def test_create_escrow_with_releasers_sends_the_spec_arguments(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(9))
    result = client(server, keypair).create_escrow_with_releasers(
        payee=RELEASERS[0].public_key,
        token=TOKEN_ID,
        amount=300,
        condition_ref="quorum",
        releasers=[keypair.public_key, *(k.public_key for k in RELEASERS[1:])],
        threshold=2,
        refund_after=1_900_000_000,
        notify_payee=False,
        refund_to=RELEASERS[0].public_key,
    )
    assert result == escrow.CreateEscrowResult(escrow_id=9, tx_hash="ab" * 32, ledger=123)
    function, args = invoked(server)
    assert function == "create_escrow_with_releasers"
    assert_matches_spec(function, args)
    native = scval.to_native(args[5])
    assert [address.address for address in native] == [
        keypair.public_key,
        *(k.public_key for k in RELEASERS[1:]),
    ]
    assert scval.from_uint32(args[6]) == 2
    assert scval.from_uint64(args[7]) == 1_900_000_000
    assert scval.from_bool(args[8]) is False
    assert scval.from_address(args[9]).address == RELEASERS[0].public_key


@pytest.mark.parametrize(
    "overrides",
    [
        {"releasers": []},
        {"releasers": [Keypair.random().public_key] * 2},
        {"releasers": [Keypair.random().public_key for _ in range(11)]},
        {"releasers": ["not-an-address"]},
        {"threshold": 0},
        {"threshold": 4},
        {"threshold": True},
        {"threshold": 1.5},
    ],
)
def test_create_escrow_with_releasers_validates_releaser_set(
    keypair: Keypair, overrides: dict[str, Any]
) -> None:
    server = FakeServer()
    kwargs: dict[str, Any] = {
        "payee": RELEASERS[0].public_key,
        "token": TOKEN_ID,
        "amount": 300,
        "condition_ref": "quorum",
        "releasers": [keypair.public_key, RELEASERS[1].public_key],
        "threshold": 2,
        **overrides,
    }
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_escrow_with_releasers(**kwargs)
    assert server.calls == []


def test_create_escrow_with_releasers_rejects_the_contract_as_a_releaser(
    keypair: Keypair,
) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="contract"):
        client(server, keypair).create_escrow_with_releasers(
            payee=RELEASERS[0].public_key,
            token=TOKEN_ID,
            amount=300,
            condition_ref="quorum",
            releasers=[keypair.public_key, CONTRACT_ID],
            threshold=2,
        )
    assert server.calls == []


@pytest.mark.parametrize("function", ["release_with_approvals", "refund_with_approvals"])
def test_approval_settlement_signs_one_entry_per_approver(keypair: Keypair, function: str) -> None:
    approvers = [RELEASERS[0], RELEASERS[2]]
    server = FakeServer(
        read_result=escrow_record(keypair, RELEASERS, 2),
        add_auth=[foreign_auth_entry(k.public_key, function) for k in approvers],
    )
    signer_client = EscrowClient(
        CONTRACT_ID,
        signer=keypair,
        server=server,
        approval_expiration_ledgers=50,
    )
    result = getattr(signer_client, function)(7, approvers)
    assert result == escrow.TxResult(tx_hash="ab" * 32, ledger=123)

    name, args = invoked(server)
    assert name == function
    assert_matches_spec(function, args)
    assert scval.from_uint64(args[0]) == 7
    assert [address.address for address in scval.to_native(args[1])] == [
        keypair_.public_key for keypair_ in approvers
    ]

    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1  # one envelope signature, not one per approver
    entries = sent.transaction.operations[0].auth
    assert len(entries) == 2
    for entry in entries:
        assert entry.credentials.type == xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS
        assert entry.credentials.address.signature.type != xdr.SCValType.SCV_VOID
        # Bounded lifetime: latest ledger (500) + the configured 50.
        assert entry.credentials.address.signature_expiration_ledger.uint32 == 550
    signed = {Address.from_xdr_sc_address(e.credentials.address.address).address for e in entries}
    assert signed == {keypair_.public_key for keypair_ in approvers}


@pytest.mark.parametrize("function", ["release_with_approvals", "refund_with_approvals"])
def test_approvals_refuse_an_unknown_address_before_signing(
    keypair: Keypair, function: str
) -> None:
    stranger = Keypair.random().public_key
    server = FakeServer(
        read_result=escrow_record(keypair, RELEASERS, 2),
        add_auth=[
            foreign_auth_entry(RELEASERS[0].public_key, function),
            foreign_auth_entry(stranger, function),
        ],
    )
    with pytest.raises(escrow.UnsupportedAuthorizationError, match=stranger):
        getattr(client(server, keypair), function)(7, [RELEASERS[0], RELEASERS[1]])
    assert "latest_ledger" not in [kind for kind, _ in server.calls]
    assert "send" not in [kind for kind, _ in server.calls]


@pytest.mark.parametrize("function", ["release_with_approvals", "refund_with_approvals"])
def test_an_approver_who_is_the_envelope_signer_signs_once(keypair: Keypair, function: str) -> None:
    approvers = [keypair, RELEASERS[1]]
    server = FakeServer(
        read_result=escrow_record(keypair, [keypair, RELEASERS[1]], 2),
        add_auth=[foreign_auth_entry(k.public_key, function) for k in approvers],
    )
    getattr(client(server, keypair), function)(7, approvers)

    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1
    entries = sent.transaction.operations[0].auth
    types = {entry.credentials.type for entry in entries}
    assert types == {
        xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT,
        xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS,
    }


@pytest.mark.parametrize("function", ["release_with_approvals", "refund_with_approvals"])
def test_fewer_than_threshold_approvers_fail_client_side(keypair: Keypair, function: str) -> None:
    server = FakeServer(read_result=escrow_record(keypair, RELEASERS, 2))
    with pytest.raises(escrow.ThresholdNotMetError) as info:
        getattr(client(server, keypair), function)(7, [RELEASERS[0]])
    assert info.value.contract_error == "ThresholdNotMet"
    assert "send" not in [kind for kind, _ in server.calls]


@pytest.mark.parametrize("function", ["release_with_approvals", "refund_with_approvals"])
def test_approval_lists_reject_empty_duplicate_and_non_member_approvers(
    keypair: Keypair, function: str
) -> None:
    server = FakeServer(read_result=escrow_record(keypair, RELEASERS, 2))
    signer_client = client(server, keypair)
    with pytest.raises(escrow.InvalidArgumentError, match="empty"):
        getattr(signer_client, function)(7, [])
    with pytest.raises(escrow.InvalidArgumentError, match="duplicate"):
        getattr(signer_client, function)(7, [RELEASERS[0], RELEASERS[0]])
    with pytest.raises(escrow.InvalidArgumentError, match="not a releaser"):
        getattr(signer_client, function)(7, [RELEASERS[0], Keypair.random()])
    assert "send" not in [kind for kind, _ in server.calls]


def test_timeout_refund_on_a_quorum_escrow_needs_no_approvers(keypair: Keypair) -> None:
    server = FakeServer()
    client(server, keypair).refund(7)
    name, args = invoked(server)
    assert name == "refund"
    assert_matches_spec("refund", args)
    assert [kind for kind, _ in server.calls] == ["load_account", "prepare", "send", "poll"]


# ── recurring schedules ──


def schedule_value(**overrides: Any) -> xdr.SCVal:
    payer = Keypair.random().public_key
    fields: dict[str, Any] = {
        "payer": scval.to_address(payer),
        "payee": scval.to_address(Keypair.random().public_key),
        "token": scval.to_address(TOKEN_ID),
        "amount": scval.to_int128(250),
        "condition_ref": scval.to_string("sub-1"),
        "releaser": scval.to_address(payer),
        "refund_after_seconds": scval.to_void(),
        "period_seconds": scval.to_uint64(86_400),
        "total_periods": scval.to_uint32(12),
        "periods_funded": scval.to_uint32(2),
        "next_due": scval.to_uint64(1_900_000_000),
        "cancelled": scval.to_bool(False),
    }
    fields.update(overrides)
    entries = [
        xdr.SCMapEntry(scval.to_symbol(name), value) for name, value in sorted(fields.items())
    ]
    return xdr.SCVal(xdr.SCValType.SCV_MAP, map=xdr.SCMap(entries))


def schedule_kwargs(**overrides: Any) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "payee": Keypair.random().public_key,
        "token": TOKEN_ID,
        "amount": 250,
        "condition_ref": "sub-1",
        "period_seconds": 86_400,
        "total_periods": 12,
        "first_due": 1_900_000_000,
    }
    kwargs.update(overrides)
    return kwargs


def test_create_schedule_sends_the_spec_arguments_and_returns_the_id(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(7))
    kwargs = schedule_kwargs(refund_after_seconds=3_600)
    result = client(server, keypair).create_schedule(**kwargs)
    assert result.schedule_id == 7
    assert result.tx_hash == "ab" * 32

    function, args = invoked(server)
    assert function == "create_schedule"
    assert_matches_spec("create_schedule", args)
    assert scval.from_address(args[0]).address == keypair.public_key  # payer
    assert scval.from_address(args[1]).address == kwargs["payee"]
    assert scval.from_int128(args[3]) == 250
    assert scval.from_address(args[5]).address == keypair.public_key  # releaser default
    assert scval.from_uint64(args[6]) == 3_600
    assert scval.from_uint64(args[7]) == 86_400
    assert scval.from_uint32(args[8]) == 12
    assert scval.from_uint64(args[9]) == 1_900_000_000


def test_create_schedule_without_refund_window_sends_void(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(1))
    client(server, keypair).create_schedule(**schedule_kwargs())
    _, args = invoked(server)
    assert args[6].type == xdr.SCValType.SCV_VOID


@pytest.mark.parametrize(
    "overrides",
    [
        {"amount": 0},
        {"amount": True},
        {"period_seconds": 0},
        {"total_periods": 0},
        {"total_periods": 2**32},
        {"first_due": -1},
        {"refund_after_seconds": 0},
        {"condition_ref": "x" * 65},
        {"payee": CONTRACT_ID},
        {"releaser": CONTRACT_ID},
        {"payer": Keypair.random().public_key},
        {"first_due": 2**64 - 10, "period_seconds": 5, "total_periods": 3},
    ],
)
def test_create_schedule_validates_before_any_request(
    keypair: Keypair, overrides: dict[str, Any]
) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_schedule(**schedule_kwargs(**overrides))
    assert server.calls == []


def test_fund_next_is_permissionless_and_the_signer_only_pays_fees(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(99))
    # The schedule's payer is somebody else entirely: the keeper signs alone.
    result = client(server, keypair).fund_next(5)
    assert result.escrow_id == 99
    function, args = invoked(server)
    assert function == "fund_next"
    assert_matches_spec("fund_next", args)
    assert scval.from_uint64(args[0]) == 5
    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1
    assert sent.transaction.source.account_id == keypair.public_key


def test_fund_next_without_a_signer_is_refused() -> None:
    with pytest.raises(escrow.SignerRequiredError):
        client(FakeServer()).fund_next(1)


@pytest.mark.parametrize(
    ("code", "error"),
    [
        (55, escrow.ScheduleTooEarlyError),
        (56, escrow.ScheduleCompleteError),
        (57, escrow.ScheduleCancelledError),
        (58, escrow.AllowanceExhaustedError),
    ],
)
def test_fund_next_errors_are_typed_from_simulation(
    keypair: Keypair, code: int, error: type[escrow.ContractError]
) -> None:
    server = FakeServer(prepare_error=f"HostError: Error(Contract, #{code})")
    with pytest.raises(error):
        client(server, keypair).fund_next(1)
    assert not any(kind == "send" for kind, _ in server.calls)


@pytest.mark.parametrize(
    ("code", "error"),
    [(55, escrow.ScheduleTooEarlyError), (56, escrow.ScheduleCompleteError)],
)
def test_fund_next_errors_are_typed_after_submission(
    keypair: Keypair, code: int, error: type[escrow.ContractError]
) -> None:
    server = FakeServer(
        final_status=GetTransactionStatus.FAILED, failed_events=[contract_error_event(code)]
    )
    with pytest.raises(error):
        client(server, keypair).fund_next(1)


def test_cancel_schedule_sends_the_spec_arguments(keypair: Keypair) -> None:
    server = FakeServer()
    result = client(server, keypair).cancel_schedule(3, payer=keypair.public_key)
    assert result.tx_hash == "ab" * 32
    function, args = invoked(server)
    assert function == "cancel_schedule"
    assert_matches_spec("cancel_schedule", args)
    assert scval.from_uint64(args[0]) == 3
    assert scval.from_address(args[1]).address == keypair.public_key


def test_cancel_schedule_rejects_another_payer(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).cancel_schedule(3, payer=Keypair.random().public_key)
    assert server.calls == []


def test_cancel_schedule_on_a_cancelled_schedule_is_typed(keypair: Keypair) -> None:
    server = FakeServer(prepare_error="HostError: Error(Contract, #57)")
    with pytest.raises(escrow.ScheduleCancelledError):
        client(server, keypair).cancel_schedule(3)


def test_get_schedule_decodes_without_a_signer() -> None:
    server = FakeServer(read_result=schedule_value())
    schedule = client(server).get_schedule(4)
    assert schedule.amount == 250
    assert schedule.token == TOKEN_ID
    assert schedule.condition_ref == "sub-1"
    assert schedule.refund_after_seconds is None
    assert (schedule.period_seconds, schedule.total_periods) == (86_400, 12)
    assert (schedule.periods_funded, schedule.next_due) == (2, 1_900_000_000)
    assert schedule.cancelled is False
    assert schedule.allowance_total == 3_000
    assert schedule.allowance_remaining == 2_500
    _, args = invoked(server, "simulate")
    assert scval.from_uint64(args[0]) == 4


def test_get_schedule_decodes_a_refund_window_and_cancellation() -> None:
    server = FakeServer(
        read_result=schedule_value(
            refund_after_seconds=scval.to_uint64(600), cancelled=scval.to_bool(True)
        )
    )
    schedule = client(server).get_schedule(4)
    assert schedule.refund_after_seconds == 600
    assert schedule.cancelled is True
    assert schedule.allowance_remaining == 0


def test_get_schedule_unknown_id_is_not_found() -> None:
    server = FakeServer(read_error="HostError: Error(Contract, #1)")
    with pytest.raises(escrow.NotFoundError):
        client(server).get_schedule(404)


def test_get_schedule_rejects_a_record_missing_a_field() -> None:
    value = xdr.SCVal(xdr.SCValType.SCV_MAP, map=xdr.SCMap([]))
    with pytest.raises(ValueError, match="missing field"):
        client(FakeServer(read_result=value)).get_schedule(1)


def approve_args(server: FakeServer) -> list[xdr.SCVal]:
    tx = next(tx for kind, tx in server.calls if kind == "prepare")
    invoke = tx.transaction.operations[0].host_function.invoke_contract
    assert Address.from_xdr_sc_address(invoke.contract_address).address == TOKEN_ID
    assert invoke.function_name.sc_symbol.decode() == "approve"
    return list(invoke.args)


def test_approve_schedule_allowance_calls_the_token_with_an_explicit_amount(
    keypair: Keypair,
) -> None:
    server = FakeServer()
    result = client(server, keypair).approve_schedule_allowance(TOKEN_ID, 5_000, 123_456)
    assert result.tx_hash == "ab" * 32
    args = approve_args(server)
    assert scval.from_address(args[0]).address == keypair.public_key  # from
    assert scval.from_address(args[1]).address == CONTRACT_ID  # spender
    assert scval.from_int128(args[2]) == 5_000
    assert scval.from_uint32(args[3]) == 123_456
    # An explicit amount needs no schedule read.
    assert not any(kind == "simulate" for kind, _ in server.calls)


def test_approve_schedule_allowance_defaults_to_total_periods_times_amount(
    keypair: Keypair,
) -> None:
    server = FakeServer(read_result=schedule_value())  # 12 periods x 250
    client(server, keypair).approve_schedule_allowance(TOKEN_ID, None, 123_456, schedule_id=4)
    assert scval.from_int128(approve_args(server)[2]) == 12 * 250


def test_approve_schedule_allowance_zero_revokes(keypair: Keypair) -> None:
    server = FakeServer()
    client(server, keypair).approve_schedule_allowance(TOKEN_ID, 0, 1)
    assert scval.from_int128(approve_args(server)[2]) == 0


def test_approve_schedule_allowance_default_needs_a_schedule_id(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="schedule_id"):
        client(server, keypair).approve_schedule_allowance(TOKEN_ID, None, 10)
    assert server.calls == []


def test_approve_schedule_allowance_default_rejects_a_token_mismatch(keypair: Keypair) -> None:
    other = StrKey.encode_contract(b"\x01" * 32)
    server = FakeServer(read_result=schedule_value())
    with pytest.raises(escrow.InvalidArgumentError, match="uses token"):
        client(server, keypair).approve_schedule_allowance(other, None, 10, schedule_id=1)
    assert not any(kind == "send" for kind, _ in server.calls)


@pytest.mark.parametrize(
    ("amount", "ledger"),
    [(-1, 10), (True, 10), (1.5, 10), (10, -1), (10, 2**32), (10, "9")],
)
def test_approve_schedule_allowance_validates_before_any_request(
    keypair: Keypair, amount: Any, ledger: Any
) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).approve_schedule_allowance(TOKEN_ID, amount, ledger)
    assert server.calls == []


def test_approve_schedule_allowance_rejects_a_bad_token(keypair: Keypair) -> None:
    with pytest.raises(escrow.InvalidArgumentError):
        client(FakeServer(), keypair).approve_schedule_allowance("nope", 1, 10)


def test_approve_schedule_allowance_needs_a_signer() -> None:
    with pytest.raises(escrow.SignerRequiredError):
        client(FakeServer()).approve_schedule_allowance(TOKEN_ID, 1, 10)


def test_schedule_writes_still_refuse_the_public_network() -> None:
    with pytest.raises(escrow.NetworkMismatchError):
        EscrowClient(CONTRACT_ID, network_passphrase=Network.PUBLIC_NETWORK_PASSPHRASE)


# ── streamed vesting escrows (issue #564) ──


def test_create_streamed_escrow_sends_spec_arguments(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(88))
    payee = Keypair.random().public_key
    schedule = escrow.VestingSchedule(start=1_700_000_000, end=1_700_003_600, cliff=1_700_000_600)
    result = client(server, keypair).create_streamed_escrow(
        payee=payee,
        token=TOKEN_ID,
        amount=2**70,
        condition_ref="stream-88",
        schedule=schedule,
        refund_after=1_700_010_000,
    )
    assert result == escrow.CreateEscrowResult(escrow_id=88, tx_hash="ab" * 32, ledger=123)

    name, args = invoked(server)
    assert name == "create_streamed_escrow"
    assert_matches_spec("create_streamed_escrow", args)
    assert scval.from_address(args[0]).address == keypair.public_key  # payer
    assert scval.from_address(args[1]).address == payee
    assert scval.from_address(args[2]).address == TOKEN_ID
    assert scval.from_int128(args[3]) == 2**70
    assert scval.from_string(args[4]) == b"stream-88"
    assert scval.from_address(args[5]).address == keypair.public_key  # releaser default
    assert scval.from_uint64(args[6]) == 1_700_010_000
    assert scval.to_native(args[7]) == {
        "cliff": 1_700_000_600,
        "end": 1_700_003_600,
        "start": 1_700_000_000,
    }


def test_create_streamed_escrow_optional_arguments_are_void(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(89))
    releaser = Keypair.random().public_key
    client(server, keypair).create_streamed_escrow(
        payee=Keypair.random().public_key,
        token=TOKEN_ID,
        amount=100,
        condition_ref="stream-89",
        releaser=releaser,
        schedule=escrow.VestingSchedule(start=100, end=200),
    )
    _, args = invoked(server)
    assert_matches_spec("create_streamed_escrow", args)
    assert scval.from_address(args[5]).address == releaser
    assert args[6].type == xdr.SCValType.SCV_VOID
    assert scval.to_native(args[7]) == {"cliff": None, "end": 200, "start": 100}


@pytest.mark.parametrize(
    "schedule",
    [
        escrow.VestingSchedule(start=500, end=500),
        escrow.VestingSchedule(start=600, end=500),
        escrow.VestingSchedule(start=500, end=600, cliff=499),
        escrow.VestingSchedule(start=500, end=600, cliff=601),
    ],
)
def test_create_streamed_escrow_rejects_invalid_schedule_before_request(
    keypair: Keypair, schedule: escrow.VestingSchedule
) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidVestingScheduleError) as info:
        client(server, keypair).create_streamed_escrow(
            payee=Keypair.random().public_key,
            token=TOKEN_ID,
            amount=100,
            condition_ref="bad-stream",
            schedule=schedule,
        )
    assert info.value.code == 49
    assert server.calls == []


def test_create_streamed_escrow_rejects_mismatched_payer_before_request(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="payer"):
        client(server, keypair).create_streamed_escrow(
            payee=Keypair.random().public_key,
            payer=Keypair.random().public_key,
            token=TOKEN_ID,
            amount=100,
            condition_ref="stream",
            schedule=escrow.VestingSchedule(start=100, end=200),
        )
    assert server.calls == []


def test_get_vesting_without_a_signer() -> None:
    record = scval.to_map(
        {
            scval.to_symbol("claimable_amount"): scval.to_int128(400),
            scval.to_symbol("schedule"): scval.to_map(
                {
                    scval.to_symbol("cliff"): scval.to_void(),
                    scval.to_symbol("end"): scval.to_uint64(2_000),
                    scval.to_symbol("start"): scval.to_uint64(1_000),
                }
            ),
            scval.to_symbol("total_amount"): scval.to_int128(1_000),
            scval.to_symbol("vested_amount"): scval.to_int128(600),
            scval.to_symbol("withdrawn_amount"): scval.to_int128(200),
        }
    )
    server = FakeServer(read_result=record)
    got = client(server).get_vesting(12)
    assert got == escrow.VestingInfo(
        schedule=escrow.VestingSchedule(start=1_000, end=2_000, cliff=None),
        total_amount=1_000,
        vested_amount=600,
        withdrawn_amount=200,
        claimable_amount=400,
    )
    name, args = invoked(server, "simulate")
    assert name == "get_vesting"
    assert_matches_spec("get_vesting", args)
    assert scval.from_uint64(args[0]) == 12


def test_get_vesting_non_streamed_maps_to_not_streamed_error() -> None:
    server = FakeServer(read_error="HostError: Error(Contract, #48)")
    with pytest.raises(escrow.NotStreamedError) as info:
        client(server).get_vesting(12)
    assert info.value.code == 48


def test_withdraw_returns_contract_paid_amount(keypair: Keypair) -> None:
    paid = 2**70 + 17
    server = FakeServer(return_value=scval.to_int128(paid))
    result = client(server, keypair).withdraw(12)
    assert result == escrow.WithdrawResult(amount=paid, tx_hash="ab" * 32, ledger=123)

    name, args = invoked(server)
    assert name == "withdraw"
    assert_matches_spec("withdraw", args)
    assert scval.from_uint64(args[0]) == 12
    assert scval.from_address(args[1]).address == keypair.public_key


def test_withdraw_payee_must_be_signer_and_requires_signer(keypair: Keypair) -> None:
    with pytest.raises(escrow.SignerRequiredError):
        client(FakeServer()).withdraw(12)
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="payee"):
        client(server, keypair).withdraw(12, payee=Keypair.random().public_key)
    assert server.calls == []


def test_withdraw_nothing_to_withdraw_maps_to_typed_error(keypair: Keypair) -> None:
    server = FakeServer(prepare_error="HostError: Error(Contract, #50)")
    with pytest.raises(escrow.NothingToWithdrawError) as info:
        client(server, keypair).withdraw(12)
    assert info.value.code == 50
    assert "send" not in [kind for kind, _ in server.calls]


# ── bulk reads: next_escrow_id and get_escrows (issue #570) ──


class DispatchServer(FakeServer):
    """FakeServer that routes ``simulate_transaction`` by invoked function."""

    def __init__(self, handler: Any) -> None:
        super().__init__()
        self._handler = handler

    def simulate_transaction(self, tx: Any) -> Any:
        self.calls.append(("simulate", tx))
        invoke = tx.transaction.operations[0].host_function.invoke_contract
        fn = invoke.function_name.sc_symbol.decode()
        args = list(invoke.args)
        result, error = self._handler(fn, args)
        results = [SimpleNamespace(xdr=result.to_xdr())] if result is not None else None
        return SimpleNamespace(error=error, results=results)


def _funded_record(escrow_id: int, payer: Keypair) -> xdr.SCVal:
    return scval.to_map(
        {
            scval.to_symbol("payer"): scval.to_address(payer.public_key),
            scval.to_symbol("payee"): scval.to_address(RELEASERS[0].public_key),
            scval.to_symbol("token"): scval.to_address(TOKEN_ID),
            scval.to_symbol("amount"): scval.to_int128(100 + escrow_id),
            scval.to_symbol("condition_ref"): scval.to_string(f"order-{escrow_id}"),
            scval.to_symbol("status"): scval.to_vec([scval.to_symbol("Funded")]),
            scval.to_symbol("releasers"): scval.to_vec([scval.to_address(payer.public_key)]),
            scval.to_symbol("threshold"): scval.to_uint32(1),
        }
    )


def test_max_get_escrows_matches_contract_constant() -> None:
    constants_rs = (REPO / "contracts" / "escrow" / "src" / "constants.rs").read_text()
    match = re.search(r"pub const MAX_GET_ESCROWS:\s*u32\s*=\s*(\d+);", constants_rs)
    assert match is not None
    assert escrow.MAX_GET_ESCROWS == int(match.group(1)) == 24


@pytest.mark.parametrize("counter", [0, 42])
def test_next_escrow_id_without_a_signer(counter: int) -> None:
    server = FakeServer(read_result=scval.to_uint64(counter))
    assert client(server).next_escrow_id() == counter
    name, args = invoked(server, "simulate")
    assert name == "next_escrow_id"
    assert_matches_spec("next_escrow_id", args)
    assert args == []
    tx = server.calls[0][1]
    assert tx.transaction.source.account_id.startswith("GAAAA")
    assert tx.signatures == []


def test_get_escrows_empty_makes_no_rpc_calls() -> None:
    server = FakeServer()
    assert client(server).get_escrows([]) == {}
    assert client(server).get_escrows(iter([]), with_status=True) == {}
    assert server.calls == []


@pytest.mark.parametrize(
    ("ids", "with_status"),
    [
        ("123", False),
        (b"123", False),
        (42, False),
        ([1, -1], False),
        ([True], False),
        ([2**64], False),
        (["1"], False),
        ([1], "yes"),
    ],
)
def test_get_escrows_validates_inputs_before_any_request(ids: Any, with_status: Any) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server).get_escrows(ids, with_status=with_status)
    assert server.calls == []


@pytest.mark.parametrize(
    ("count", "expected_chunks"),
    [
        (1, [1]),
        (24, [24]),
        (25, [24, 1]),
        (48, [24, 24]),
        (50, [24, 24, 2]),
    ],
)
def test_get_escrows_chunks_at_max_get_escrows_boundaries(
    keypair: Keypair, count: int, expected_chunks: list[int]
) -> None:
    seen_chunks: list[list[int]] = []

    def handle(fn: str, args: list[xdr.SCVal]) -> tuple[xdr.SCVal | None, str | None]:
        assert fn == "get_escrows"
        assert_matches_spec("get_escrows", args)
        chunk_ids = [scval.from_uint64(item) for item in args[0].vec.sc_vec]
        assert len(chunk_ids) <= escrow.MAX_GET_ESCROWS
        seen_chunks.append(chunk_ids)
        return scval.to_vec([_funded_record(i, keypair) for i in chunk_ids]), None

    server = DispatchServer(handle)
    ids = list(range(100, 100 + count))
    result = client(server).get_escrows(ids)

    assert [len(chunk) for chunk in seen_chunks] == expected_chunks
    assert list(result.keys()) == ids
    for escrow_id in ids:
        record = result[escrow_id]
        assert record is not None
        assert record.amount == 100 + escrow_id
        assert record.condition_ref == f"order-{escrow_id}"


def test_get_escrows_preserves_order_and_deduplicates(keypair: Keypair) -> None:
    sent_ids: list[int] = []

    def handle(fn: str, args: list[xdr.SCVal]) -> tuple[xdr.SCVal | None, str | None]:
        assert fn == "get_escrows"
        chunk_ids = [scval.from_uint64(item) for item in args[0].vec.sc_vec]
        sent_ids.extend(chunk_ids)
        return scval.to_vec([_funded_record(i, keypair) for i in chunk_ids]), None

    server = DispatchServer(handle)
    result = client(server).get_escrows([10, 3, 10, 7, 3])
    assert sent_ids == [10, 3, 7]
    assert list(result.keys()) == [10, 3, 7]
    assert [result[i].amount for i in (10, 3, 7) if result[i] is not None] == [110, 103, 107]


def test_get_escrows_none_handling_without_status(keypair: Keypair) -> None:
    called_functions: list[str] = []

    def handle(fn: str, args: list[xdr.SCVal]) -> tuple[xdr.SCVal | None, str | None]:
        called_functions.append(fn)
        assert fn == "get_escrows"
        chunk_ids = [scval.from_uint64(item) for item in args[0].vec.sc_vec]
        items = [_funded_record(i, keypair) if i == 2 else scval.to_void() for i in chunk_ids]
        return scval.to_vec(items), None

    server = DispatchServer(handle)
    result = client(server).get_escrows([5, 2, 99])
    assert called_functions == ["get_escrows"]
    assert list(result.keys()) == [5, 2, 99]
    assert result[5] is None
    assert result[2] is not None and result[2].amount == 102
    assert result[99] is None


def test_get_escrows_with_status_fills_terminal_status_and_keeps_unknown_none(
    keypair: Keypair,
) -> None:
    status_lookups: list[int] = []
    terminal_statuses = {
        1: "Released",
        3: "Refunded",
        4: "Cancelled",
    }

    def handle(fn: str, args: list[xdr.SCVal]) -> tuple[xdr.SCVal | None, str | None]:
        if fn == "get_escrows":
            chunk_ids = [scval.from_uint64(item) for item in args[0].vec.sc_vec]
            items = [_funded_record(i, keypair) if i == 2 else scval.to_void() for i in chunk_ids]
            return scval.to_vec(items), None
        if fn == "get_status":
            assert_matches_spec("get_status", args)
            escrow_id = scval.from_uint64(args[0])
            status_lookups.append(escrow_id)
            if escrow_id in terminal_statuses:
                return scval.to_vec([scval.to_symbol(terminal_statuses[escrow_id])]), None
            return None, "HostError: Error(Contract, #1)"
        raise AssertionError(f"unexpected function {fn}")

    server = DispatchServer(handle)
    result = client(server).get_escrows([4, 2, 99, 1, 3], with_status=True)

    assert list(result.keys()) == [4, 2, 99, 1, 3]
    assert status_lookups == [4, 99, 1, 3]  # funded id 2 is not re-queried
    assert result[4] is EscrowStatus.CANCELLED
    assert isinstance(result[2], escrow.Escrow) and result[2].amount == 102
    assert result[99] is None
    assert result[1] is EscrowStatus.RELEASED
    assert result[3] is EscrowStatus.REFUNDED


def test_get_escrows_with_status_propagates_non_not_found_errors() -> None:
    def handle(fn: str, args: list[xdr.SCVal]) -> tuple[xdr.SCVal | None, str | None]:
        if fn == "get_escrows":
            return scval.to_vec([scval.to_void()]), None
        return None, "HostError: Error(WasmVm, InvalidAction)"

    with pytest.raises(escrow.SimulationFailure):
        client(DispatchServer(handle)).get_escrows([1], with_status=True)


def test_get_escrows_length_mismatch_is_simulation_failure() -> None:
    server = FakeServer(read_result=scval.to_vec([scval.to_void()]))
    with pytest.raises(escrow.SimulationFailure, match="expected 2 results, got 1"):
        client(server).get_escrows([1, 2])


def test_get_escrows_contract_error_propagates() -> None:
    server = FakeServer(read_error="HostError: Error(Contract, #25)")
    with pytest.raises(escrow.BatchTooLargeError):
        client(server).get_escrows([1, 2])


# ── pooled escrows (issue #563) ──


def test_create_pooled_escrow_routes_and_matches_the_spec(keypair: Keypair) -> None:
    base = {
        "payee": Keypair.random().public_key,
        "token": TOKEN_ID,
        "funding_target": 1_000,
        "condition_ref": "round-1",
        "funding_deadline": 2_000,
    }
    for extra, function in (
        ({}, "create_pooled_escrow"),
        ({"release_deadline": 3_000}, "create_pooled_release_deadline"),
    ):
        server = FakeServer(return_value=scval.to_uint64(12))
        assert client(server, keypair).create_pooled_escrow(**base, **extra).escrow_id == 12
        name, args = invoked(server)
        assert name == function
        assert_matches_spec(function, args)


def test_create_pooled_quorum_escrow_matches_the_spec(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(13))
    result = client(server, keypair).create_pooled_quorum_escrow(
        payee=Keypair.random().public_key,
        token=TOKEN_ID,
        funding_target=1_000,
        condition_ref="round-2",
        releasers=[releaser.public_key for releaser in RELEASERS],
        threshold=2,
        funding_deadline=2_000,
    )
    assert result.escrow_id == 13
    name, args = invoked(server)
    assert name == "create_pooled_quorum_escrow"
    assert_matches_spec(name, args)


@pytest.mark.parametrize(
    "overrides",
    [
        {"funding_target": 0},
        {"funding_deadline": 0},
        {"release_deadline": 2_000},
        {"creator": Keypair.random().public_key},
    ],
)
def test_create_pooled_escrow_validates_before_any_request(
    keypair: Keypair, overrides: dict[str, Any]
) -> None:
    params: dict[str, Any] = {
        "payee": Keypair.random().public_key,
        "token": TOKEN_ID,
        "funding_target": 1_000,
        "condition_ref": "round-3",
        "funding_deadline": 2_000,
    }
    server = FakeServer()
    with pytest.raises(escrow.EscrowError):
        client(server, keypair).create_pooled_escrow(**{**params, **overrides})
    assert server.calls == []


def test_pooled_writes_match_the_spec(keypair: Keypair) -> None:
    calls: list[tuple[str, Any]] = [
        ("contribute", lambda c: c.contribute(5, 250)),
        ("claim_refund", lambda c: c.claim_refund(5)),
        ("close_failed_round", lambda c: c.close_failed_round(5)),
    ]
    for function, call in calls:
        server = FakeServer()
        call(client(server, keypair))
        name, args = invoked(server)
        assert name == function
        assert_matches_spec(function, args)


def test_get_pooled_decodes_with_and_without_a_release_deadline() -> None:
    def record(release: xdr.SCVal) -> xdr.SCVal:
        return scval.to_map(
            {
                scval.to_symbol("funding_target"): scval.to_int128(1_000),
                scval.to_symbol("funding_deadline"): scval.to_uint64(2_000),
                scval.to_symbol("release_deadline"): release,
            }
        )

    server = FakeServer(read_result=record(scval.to_uint64(3_000)))
    assert client(server).get_pooled(5) == escrow.PooledData(1_000, 2_000, 3_000)
    name, args = invoked(server, "simulate")
    assert name == "get_pooled"
    assert_matches_spec("get_pooled", args)

    server = FakeServer(read_result=record(scval.to_void()))
    assert client(server).get_pooled(5).release_deadline is None


def test_get_pooled_on_a_non_pooled_escrow() -> None:
    with pytest.raises(escrow.NotPooledError):
        client(FakeServer(read_error="HostError: Error(Contract, #26)")).get_pooled(5)


def test_get_contribution_decodes_and_returns_none_for_a_stranger() -> None:
    contributor = Keypair.random().public_key
    record = scval.to_map(
        {
            scval.to_symbol("amount"): scval.to_int128(250),
            scval.to_symbol("refunded"): scval.to_bool(False),
        }
    )
    server = FakeServer(read_result=record)
    assert client(server).get_contribution(5, contributor) == escrow.Contribution(250, False)
    name, args = invoked(server, "simulate")
    assert name == "get_contribution"
    assert_matches_spec("get_contribution", args)

    assert client(FakeServer(read_result=scval.to_void())).get_contribution(5, contributor) is None


def multi_party_record(
    *, payer: str, releaser: str, payee: str, refund_after: int | None
) -> xdr.SCVal:
    return scval.to_map(
        {
            scval.to_symbol("payer"): scval.to_address(payer),
            scval.to_symbol("payee"): scval.to_address(payee),
            scval.to_symbol("token"): scval.to_address(TOKEN_ID),
            scval.to_symbol("amount"): scval.to_int128(10_000_000),
            scval.to_symbol("condition_ref"): scval.to_string("rotation-test"),
            scval.to_symbol("status"): scval.to_vec([scval.to_symbol("Funded")]),
            scval.to_symbol("releasers"): scval.to_vec([scval.to_address(releaser)]),
            scval.to_symbol("threshold"): scval.to_uint32(1),
            scval.to_symbol("refund_after"): scval.to_void()
            if refund_after is None
            else scval.to_uint64(refund_after),
        }
    )


def sent_auth_addresses(server: FakeServer) -> set[str]:
    sent = next(tx for kind, tx in server.calls if kind == "send")
    addresses: set[str] = set()
    for entry in sent.transaction.operations[0].auth:
        address = getattr(entry.credentials, "address", None)
        if address is not None:
            addresses.add(Address.from_xdr_sc_address(address.address).address)
    return addresses


def test_rotate_releaser_signs_payer_and_releaser_auth_entries() -> None:
    payer, releaser = Keypair.random(), Keypair.random()
    new_releaser = Keypair.random().public_key
    server = FakeServer(
        read_result=multi_party_record(
            payer=payer.public_key,
            releaser=releaser.public_key,
            payee=Keypair.random().public_key,
            refund_after=2_000,
        ),
        add_auth=[
            foreign_auth_entry(payer.public_key, "rotate_releaser"),
            foreign_auth_entry(releaser.public_key, "rotate_releaser"),
        ],
    )
    result = client(server).rotate_releaser(7, new_releaser, releaser=releaser, payer=payer)
    assert result == escrow.TxResult(tx_hash="ab" * 32, ledger=123)
    function, args = invoked(server)
    assert function == "rotate_releaser"
    assert_matches_spec(function, args)
    assert scval.from_uint64(args[0]) == 7
    assert scval.from_address(args[1]).address == releaser.public_key
    assert scval.from_address(args[2]).address == new_releaser
    assert sent_auth_addresses(server) == {releaser.public_key}
    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1  # payer's source-account auth is the envelope signature


def test_same_address_rotation_needs_one_auth_signature() -> None:
    payer = Keypair.random()
    server = FakeServer(
        read_result=multi_party_record(
            payer=payer.public_key,
            releaser=payer.public_key,
            payee=Keypair.random().public_key,
            refund_after=2_000,
        ),
        add_auth=[foreign_auth_entry(payer.public_key, "rotate_releaser")],
    )
    client(server).rotate_releaser(7, Keypair.random().public_key, releaser=payer, payer=payer)
    assert sent_auth_addresses(server) == set()
    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1
    assert "latest_ledger" not in [kind for kind, _ in server.calls]


def test_extend_refund_after_signs_both_roles_and_sends_deadline() -> None:
    payer, releaser = Keypair.random(), Keypair.random()
    server = FakeServer(
        read_result=multi_party_record(
            payer=payer.public_key,
            releaser=releaser.public_key,
            payee=Keypair.random().public_key,
            refund_after=2_000,
        ),
        add_auth=[
            foreign_auth_entry(payer.public_key, "extend_refund_after"),
            foreign_auth_entry(releaser.public_key, "extend_refund_after"),
        ],
    )
    client(server).extend_refund_after(7, 2_100, payer=payer, releaser=releaser)
    function, args = invoked(server)
    assert function == "extend_refund_after"
    assert_matches_spec(function, args)
    assert scval.from_uint64(args[0]) == 7
    assert scval.from_uint64(args[1]) == 2_100
    assert sent_auth_addresses(server) == {releaser.public_key}
    sent = next(tx for kind, tx in server.calls if kind == "send")
    assert len(sent.signatures) == 1


@pytest.mark.parametrize(
    ("method", "new_deadline"),
    [("rotate", None), ("extend", 2_000)],
)
def test_multi_party_amendments_validate_preconditions_before_request(
    method: str, new_deadline: int | None
) -> None:
    payer, releaser = Keypair.random(), Keypair.random()
    server = FakeServer(
        read_result=multi_party_record(
            payer=payer.public_key,
            releaser=releaser.public_key,
            payee=Keypair.random().public_key,
            refund_after=2_000,
        )
    )
    with pytest.raises(escrow.InvalidArgumentError):
        if method == "rotate":
            client(server).rotate_releaser(7, releaser.public_key, releaser=releaser, payer=payer)
        else:
            client(server).extend_refund_after(7, new_deadline, payer=payer, releaser=releaser)
    assert "prepare" not in [kind for kind, _ in server.calls]


class ChunkServer(FakeServer):
    """Answers each transaction in turn: a return value, or a contract error code."""

    def __init__(self, *answers: xdr.SCVal | int) -> None:
        super().__init__()
        self.answers = list(answers)

    def poll_transaction(self, tx_hash: str, max_attempts: int = 30) -> Any:
        answer = self.answers.pop(0)
        if isinstance(answer, int):
            self.final_status = GetTransactionStatus.FAILED
            self.failed_events = [contract_error_event(answer)]
        else:
            self.return_value = answer
        return super().poll_transaction(tx_hash, max_attempts)


def batch_args(server: FakeServer) -> list[tuple[str, list[xdr.SCVal]]]:
    calls = []
    for kind, tx in server.calls:
        if kind == "prepare":
            invoke = tx.transaction.operations[0].host_function.invoke_contract
            calls.append((invoke.function_name.sc_symbol.decode(), list(invoke.args)))
    return calls


def ids(*values: int) -> xdr.SCVal:
    return scval.to_vec([scval.to_uint64(value) for value in values])


def settle_result(code: int | None) -> xdr.SCVal:
    """``Result<(), Error>`` as the contract returns it: void, or an SCV_ERROR."""
    if code is None:
        return scval.to_void()
    return xdr.SCVal(
        xdr.SCValType.SCV_ERROR,
        error=xdr.SCError(xdr.SCErrorType.SCE_CONTRACT, contract_code=xdr.Uint32(code)),
    )


def create_item(**overrides: Any) -> escrow.CreateItem:
    fields: dict[str, Any] = {
        "payee": NEW_PAYEE,
        "token": TOKEN_ID,
        "amount": 10,
        "condition_ref": "batch",
        "releaser": NEW_PAYEE,
    }
    return escrow.CreateItem(**{**fields, **overrides})


def test_batch_limits_match_the_contract() -> None:
    source = (REPO / "contracts/escrow/src/constants.rs").read_text()
    for name in ("MAX_BATCH_SIZE", "MAX_SETTLE_OPS"):
        match = re.search(rf"pub const {name}: u32 = (\d+);", source)
        assert match is not None
        assert getattr(escrow, name) == int(match.group(1))


def test_create_escrows_chunks_and_keeps_input_order(keypair: Keypair) -> None:
    server = ChunkServer(ids(*range(16)), ids(16))
    items = [create_item(amount=n + 1, refund_after=99 if n else None) for n in range(17)]

    assert client(server, keypair).create_escrows(items) == list(range(17))

    calls = batch_args(server)
    assert [(fn, len(args[1].vec.sc_vec)) for fn, args in calls] == [
        ("create_escrows", 16),
        ("create_escrows", 1),
    ]
    assert_matches_spec(*calls[0])
    first, second = (scval.to_native(v) for v in calls[0][1][1].vec.sc_vec[:2])
    assert list(first) == ["amount", "condition_ref", "payee", "refund_after", "releaser", "token"]
    assert (first["amount"], first["refund_after"]) == (1, None)
    assert (second["amount"], second["refund_after"]) == (2, 99)


def test_settle_many_decodes_void_and_error_results(keypair: Keypair) -> None:
    results = [settle_result(None)] * 11 + [settle_result(4)]
    server = ChunkServer(scval.to_vec(results), scval.to_vec([settle_result(3)]))
    ops = [(n, escrow.SettleAction.RELEASE) for n in range(12)] + [(12, escrow.SettleAction.REFUND)]

    outcomes = client(server, keypair).settle_many(ops)

    assert [(o.escrow_id, o.action) for o in outcomes] == ops
    assert [o.ok for o in outcomes] == [True] * 11 + [False, False]
    assert isinstance(outcomes[11].error, escrow.NotFundedError)
    assert isinstance(outcomes[12].error, escrow.UnauthorizedError)
    calls = batch_args(server)
    assert [(fn, len(args[1].vec.sc_vec)) for fn, args in calls] == [
        ("settle_many", 12),
        ("settle_many", 1),
    ]
    assert scval.to_native(calls[1][1][1]) == [[12, ["Refund"]]]


def test_interrupted_batches_report_what_committed(keypair: Keypair) -> None:
    server = ChunkServer(ids(*range(16)), 44)
    with pytest.raises(escrow.BatchInterruptedError) as created:
        client(server, keypair).create_escrows([create_item()] * 17)
    assert created.value.completed == list(range(16))
    assert isinstance(created.value.cause, escrow.ContractError)
    assert created.value.cause.code == 44

    settled = ChunkServer(scval.to_vec([settle_result(None)] * 12), 9)
    ops = [(n, escrow.SettleAction.RELEASE) for n in range(13)]
    with pytest.raises(escrow.BatchInterruptedError) as stopped:
        client(settled, keypair).settle_many(ops)
    assert [o.escrow_id for o in stopped.value.completed] == list(range(12))


def test_first_chunk_failure_raises_its_own_error(keypair: Keypair) -> None:
    with pytest.raises(escrow.UnauthorizedError):
        client(ChunkServer(3), keypair).create_escrows([create_item()])


def test_batches_validate_every_item_before_sending(keypair: Keypair) -> None:
    server = FakeServer()
    c = client(server, keypair)
    with pytest.raises(escrow.InvalidArgumentError, match=r"items\[16\]"):
        c.create_escrows([create_item()] * 16 + [create_item(amount=0)])
    with pytest.raises(escrow.InvalidArgumentError, match=r"ops\[1\]"):
        c.settle_many([(1, escrow.SettleAction.RELEASE), (2, "Release")])  # type: ignore[list-item]
    with pytest.raises(escrow.InvalidArgumentError, match="payer"):
        c.create_escrows([create_item()], payer=NEW_PAYEE)
    assert c.create_escrows([]) == []
    assert c.settle_many([]) == []
    assert server.calls == []
