from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from stellar_sdk import Address, Keypair, Network, scval, xdr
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


# ── pooled escrows (issue #563) ──
#
# The Python client wraps the eight pooled entry points, mirrors the
# TypeScript SDK's argument order (contract-spec.json) and client-side checks,
# and decodes PooledData / Option<Contribution>.

POOLED_PAYEE = Keypair.random().public_key
POOLED_FUNDING_DEADLINE = 1_900_000_000
POOLED_RELEASE_DEADLINE = 1_900_086_400


def pooled_record(release_deadline: int | None = None) -> xdr.SCVal:
    fields = {
        scval.to_symbol("funding_target"): scval.to_int128(2**70),
        scval.to_symbol("funding_deadline"): scval.to_uint64(POOLED_FUNDING_DEADLINE),
    }
    if release_deadline is not None:
        fields[scval.to_symbol("release_deadline")] = scval.to_uint64(release_deadline)
    return scval.to_map(fields)


def contribution_record(amount: int = 400, refunded: bool = False) -> xdr.SCVal:
    return scval.to_map(
        {
            scval.to_symbol("amount"): scval.to_int128(amount),
            scval.to_symbol("refunded"): scval.to_bool(refunded),
        }
    )


def test_create_pooled_escrow_sends_the_spec_arguments(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(55))
    result = client(server, keypair).create_pooled_escrow(
        payee=POOLED_PAYEE,
        token=TOKEN_ID,
        funding_target=2**70,
        condition_ref="pool-1",
        funding_deadline=POOLED_FUNDING_DEADLINE,
    )
    assert result == escrow.CreateEscrowResult(escrow_id=55, tx_hash="ab" * 32, ledger=123)

    function, args = invoked(server)
    assert function == "create_pooled_escrow"
    assert_matches_spec(function, args)
    assert scval.from_address(args[0]).address == keypair.public_key  # creator default
    assert scval.from_address(args[1]).address == POOLED_PAYEE
    assert scval.from_address(args[2]).address == TOKEN_ID
    assert scval.from_int128(args[3]) == 2**70
    assert scval.from_string(args[4]) == b"pool-1"
    assert scval.from_address(args[5]).address == keypair.public_key  # releaser default
    assert scval.from_uint64(args[6]) == POOLED_FUNDING_DEADLINE


def test_create_pooled_escrow_routes_to_release_deadline_when_set(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(56))
    releaser = Keypair.random().public_key
    result = client(server, keypair).create_pooled_escrow(
        payee=POOLED_PAYEE,
        token=TOKEN_ID,
        funding_target=500,
        condition_ref="pool-2",
        funding_deadline=POOLED_FUNDING_DEADLINE,
        release_deadline=POOLED_RELEASE_DEADLINE,
        releaser=releaser,
    )
    assert result.escrow_id == 56

    function, args = invoked(server)
    assert function == "create_pooled_release_deadline"
    assert_matches_spec(function, args)
    assert scval.from_address(args[5]).address == releaser
    assert scval.from_uint64(args[7]) == POOLED_RELEASE_DEADLINE


@pytest.mark.parametrize(
    "overrides",
    [
        {"funding_target": 0},
        {"funding_target": -1},
        {"funding_target": 2**127},
        {"funding_deadline": 0},
        {"funding_deadline": -1},
        {"funding_deadline": True},
        {"release_deadline": POOLED_FUNDING_DEADLINE},
        {"release_deadline": POOLED_FUNDING_DEADLINE - 1},
        {"payee": "not-an-address"},
        {"condition_ref": "x" * 65},
        {"creator": Keypair.random().public_key},
    ],
)
def test_create_pooled_escrow_validates_before_any_request(
    keypair: Keypair, overrides: dict[str, Any]
) -> None:
    server = FakeServer()
    kwargs: dict[str, Any] = {
        "payee": POOLED_PAYEE,
        "token": TOKEN_ID,
        "funding_target": 500,
        "condition_ref": "pool-1",
        "funding_deadline": POOLED_FUNDING_DEADLINE,
        **overrides,
    }
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_pooled_escrow(**kwargs)
    assert server.calls == []


def test_create_pooled_quorum_escrow_sends_the_spec_arguments(keypair: Keypair) -> None:
    server = FakeServer(return_value=scval.to_uint64(57))
    releasers = [keypair.public_key, RELEASERS[0].public_key, RELEASERS[1].public_key]
    result = client(server, keypair).create_pooled_quorum_escrow(
        payee=POOLED_PAYEE,
        token=TOKEN_ID,
        funding_target=900,
        condition_ref="pool-quorum",
        releasers=releasers,
        threshold=2,
        funding_deadline=POOLED_FUNDING_DEADLINE,
    )
    assert result == escrow.CreateEscrowResult(escrow_id=57, tx_hash="ab" * 32, ledger=123)

    function, args = invoked(server)
    assert function == "create_pooled_quorum_escrow"
    assert_matches_spec(function, args)
    assert [address.address for address in scval.to_native(args[5])] == releasers
    assert scval.from_uint32(args[6]) == 2
    assert scval.from_uint64(args[7]) == POOLED_FUNDING_DEADLINE


@pytest.mark.parametrize(
    "overrides",
    [
        {"funding_target": 0},
        {"funding_deadline": 0},
        {"releasers": []},
        {"releasers": [Keypair.random().public_key] * 2},
        {"threshold": 0},
        {"threshold": 4},
        {"threshold": True},
    ],
)
def test_create_pooled_quorum_escrow_validates(keypair: Keypair, overrides: dict[str, Any]) -> None:
    server = FakeServer()
    kwargs: dict[str, Any] = {
        "payee": POOLED_PAYEE,
        "token": TOKEN_ID,
        "funding_target": 900,
        "condition_ref": "pool-quorum",
        "releasers": [keypair.public_key, RELEASERS[0].public_key],
        "threshold": 2,
        "funding_deadline": POOLED_FUNDING_DEADLINE,
        **overrides,
    }
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).create_pooled_quorum_escrow(**kwargs)
    assert server.calls == []


@pytest.mark.parametrize(
    ("function", "call", "expected"),
    [
        ("contribute", lambda c: c.contribute(7, 2**70), [7, "SIGNER", 2**70]),
        ("claim_refund", lambda c: c.claim_refund(7), [7, "SIGNER"]),
        ("close_failed_round", lambda c: c.close_failed_round(7), [7]),
    ],
)
def test_pooled_writes_send_the_spec_arguments(
    keypair: Keypair, function: str, call: Any, expected: list[Any]
) -> None:
    server = FakeServer()
    result = call(client(server, keypair))
    assert result == escrow.TxResult(tx_hash="ab" * 32, ledger=123)
    name, args = invoked(server)
    assert name == function
    assert_matches_spec(function, args)
    decoded = [decode(arg) for arg in args]
    expected = [keypair.public_key if value == "SIGNER" else value for value in expected]
    assert decoded == expected


@pytest.mark.parametrize("amount", [0, -1, 2**127, True, 1.5])
def test_contribute_validates_the_amount_before_any_request(keypair: Keypair, amount: Any) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError):
        client(server, keypair).contribute(7, amount)
    assert server.calls == []


def test_contribute_rejects_payer_other_than_signer(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="payer"):
        client(server, keypair).contribute(7, 5, payer=Keypair.random().public_key)
    assert server.calls == []


def test_claim_refund_rejects_contributor_other_than_signer(keypair: Keypair) -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="contributor"):
        client(server, keypair).claim_refund(7, contributor=Keypair.random().public_key)
    assert server.calls == []


@pytest.mark.parametrize(
    "call",
    [
        lambda c: c.contribute(7, 5),
        lambda c: c.claim_refund(7),
        lambda c: c.close_failed_round(7),
        lambda c: c.create_pooled_escrow(
            payee=POOLED_PAYEE,
            token=TOKEN_ID,
            funding_target=500,
            condition_ref="pool-1",
            funding_deadline=POOLED_FUNDING_DEADLINE,
        ),
    ],
)
def test_pooled_writes_need_a_signer(call: Any) -> None:
    server = FakeServer()
    with pytest.raises(escrow.SignerRequiredError):
        call(client(server))
    assert server.calls == []


def test_get_pooled_decodes_with_and_without_release_deadline() -> None:
    server = FakeServer(read_result=pooled_record(POOLED_RELEASE_DEADLINE))
    got = client(server).get_pooled(7)
    assert got == escrow.PooledData(
        funding_target=2**70,
        funding_deadline=POOLED_FUNDING_DEADLINE,
        release_deadline=POOLED_RELEASE_DEADLINE,
    )
    name, args = invoked(server, "simulate")
    assert name == "get_pooled"
    assert_matches_spec(name, args)

    older = FakeServer(read_result=pooled_record())
    assert client(older).get_pooled(7) == escrow.PooledData(
        funding_target=2**70,
        funding_deadline=POOLED_FUNDING_DEADLINE,
        release_deadline=None,
    )


def test_get_contribution_decodes_none_and_a_record() -> None:
    server = FakeServer(read_result=scval.to_void())
    assert client(server).get_contribution(7, POOLED_PAYEE) is None
    name, args = invoked(server, "simulate")
    assert name == "get_contribution"
    assert_matches_spec(name, args)
    assert scval.from_address(args[1]).address == POOLED_PAYEE

    record = FakeServer(read_result=contribution_record(400, True))
    assert client(record).get_contribution(7, POOLED_PAYEE) == escrow.Contribution(
        amount=400, refunded=True
    )


def test_get_contribution_rejects_an_invalid_address_before_any_request() -> None:
    server = FakeServer()
    with pytest.raises(escrow.InvalidArgumentError, match="contributor"):
        client(server).get_contribution(7, "not-an-address")
    assert server.calls == []


@pytest.mark.parametrize(
    ("call", "code", "error"),
    [
        (lambda c: c.contribute(7, 5), 28, escrow.FundingTargetReachedError),
        (lambda c: c.contribute(7, 5), 27, escrow.FundingDeadlinePassedError),
        (lambda c: c.claim_refund(7), 30, escrow.RefundNotOpenError),
        (lambda c: c.claim_refund(7), 31, escrow.AlreadyRefundedError),
        (lambda c: c.claim_refund(7), 32, escrow.NoContributionError),
        (lambda c: c.close_failed_round(7), 30, escrow.RefundNotOpenError),
        (
            lambda c: c.create_pooled_escrow(
                payee=POOLED_PAYEE,
                token=TOKEN_ID,
                funding_target=500,
                condition_ref="pool-1",
                funding_deadline=POOLED_FUNDING_DEADLINE,
            ),
            34,
            escrow.InvalidFundingDeadlineError,
        ),
        (
            lambda c: c.create_pooled_escrow(
                payee=POOLED_PAYEE,
                token=TOKEN_ID,
                funding_target=500,
                condition_ref="pool-1",
                funding_deadline=POOLED_FUNDING_DEADLINE,
                release_deadline=POOLED_RELEASE_DEADLINE,
            ),
            61,
            escrow.InvalidReleaseDeadlineError,
        ),
    ],
)
def test_pooled_contract_errors_are_typed_and_nothing_is_sent(
    keypair: Keypair, call: Any, code: int, error: type[escrow.ContractError]
) -> None:
    server = FakeServer(prepare_error=f"HostError: Error(Contract, #{code})\n\nEvent log...")
    with pytest.raises(error) as info:
        call(client(server, keypair))
    assert info.value.code == code
    assert "send" not in [kind for kind, _ in server.calls]


def test_get_pooled_maps_not_pooled() -> None:
    server = FakeServer(read_error="HostError: Error(Contract, #26)")
    with pytest.raises(escrow.NotPooledError):
        client(server).get_pooled(7)
