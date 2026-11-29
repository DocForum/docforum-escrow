"""Version gate and the new reads, all offline (no RPC)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from stellar_sdk import Keypair, scval

import docforum_escrow as escrow
from docforum_escrow import EscrowClient, SolvencyReport
from docforum_escrow.contract_version import (
    SUPPORTED_CONTRACT_VERSION_MAX,
    SUPPORTED_CONTRACT_VERSION_MIN,
    is_supported_contract_version,
)

from .conftest import CONTRACT_ID, TOKEN_ID, FakeServer
from .test_client import assert_matches_spec, invoked

REPO = Path(__file__).resolve().parents[2]
MISSING = "HostError: Error(WasmVm, MissingValue) non-existent contract function `version`"


def make(server: FakeServer, mode: str = "off", signer: Keypair | None = None) -> EscrowClient:
    return EscrowClient(CONTRACT_ID, server=server, signer=signer, contract_version_check=mode)


def simulations(server: FakeServer) -> int:
    return sum(1 for kind, _ in server.calls if kind == "simulate")


def sends(server: FakeServer) -> int:
    return sum(1 for kind, _ in server.calls if kind == "send")


# ── cross-SDK range ──


def test_supported_range_matches_the_ts_and_go_sdks() -> None:
    ts = (REPO / "sdk/src/contract-version.ts").read_text()
    ts_match = re.search(
        r'SUPPORTED_CONTRACT_VERSIONS\s*=\s*\{\s*minInclusive:\s*"([^"]+)",\s*maxExclusive:\s*"([^"]+)"',
        ts,
    )
    assert ts_match, "could not find SUPPORTED_CONTRACT_VERSIONS in sdk/src/contract-version.ts"
    go = (REPO / "sdk-go/version.go").read_text()
    go_min = re.search(r'SupportedContractVersionMin\s*=\s*"([^"]+)"', go)
    go_max = re.search(r'SupportedContractVersionMax\s*=\s*"([^"]+)"', go)
    assert go_min and go_max, "could not find the range constants in sdk-go/version.go"
    expected = (SUPPORTED_CONTRACT_VERSION_MIN, SUPPORTED_CONTRACT_VERSION_MAX)
    assert ts_match.groups() == expected
    assert (go_min.group(1), go_max.group(1)) == expected


@pytest.mark.parametrize(
    ("version", "supported"),
    [
        ("2.0.0", True),
        ("3.1.0", True),
        ("3.9.9-rc.1", True),
        ("1.9.9", False),
        ("4.0.0", False),
        ("not-a-version", False),
        ("", False),
    ],
)
def test_is_supported_contract_version(version: str, supported: bool) -> None:
    assert is_supported_contract_version(version) is supported


# ── reads ──


def test_version_read() -> None:
    server = FakeServer(read_result=scval.to_string("3.1.0"))
    assert make(server).version() == "3.1.0"
    name, args = invoked(server, "simulate")
    assert name == "version"
    assert_matches_spec("version", args)


def test_version_missing_function_is_version_unavailable() -> None:
    with pytest.raises(escrow.VersionUnavailableError) as info:
        make(FakeServer(read_error=MISSING)).version()
    assert info.value.contract_id == CONTRACT_ID


def test_version_other_failures_are_not_version_unavailable() -> None:
    with pytest.raises(escrow.EscrowError) as info:
        make(FakeServer(read_error="simulation: connection reset")).version()
    assert not isinstance(info.value, escrow.VersionUnavailableError)


@pytest.mark.parametrize("paused", [True, False])
def test_is_paused(paused: bool) -> None:
    server = FakeServer(read_result=scval.to_bool(paused))
    assert make(server).is_paused() is paused
    name, args = invoked(server, "simulate")
    assert name == "is_paused"
    assert_matches_spec("is_paused", args)


def test_get_pause_admin_some_and_none() -> None:
    admin = Keypair.random().public_key
    some = FakeServer(read_result=scval.to_address(admin))
    assert make(some).get_pause_admin() == admin
    assert_matches_spec("get_pause_admin", invoked(some, "simulate")[1])
    assert make(FakeServer(read_result=scval.to_void())).get_pause_admin() is None


def test_get_allowed_tokens_empty_means_any_token() -> None:
    assert make(FakeServer(read_result=scval.to_vec([]))).get_allowed_tokens() == []
    server = FakeServer(read_result=scval.to_vec([scval.to_address(TOKEN_ID)]))
    assert make(server).get_allowed_tokens() == [TOKEN_ID]
    assert_matches_spec("get_allowed_tokens", invoked(server, "simulate")[1])


@pytest.mark.parametrize(
    ("balance", "liabilities", "solvent"),
    [(10, 10, True), (11, 10, True), (9, 10, False), (2**100, 2**100 - 1, True)],
)
def test_solvency(balance: int, liabilities: int, solvent: bool) -> None:
    server = FakeServer(
        read_result=scval.to_vec([scval.to_int128(balance), scval.to_int128(liabilities)])
    )
    report = make(server).solvency(TOKEN_ID)
    assert report == SolvencyReport(balance=balance, liabilities=liabilities, solvent=solvent)
    name, args = invoked(server, "simulate")
    assert name == "solvency"
    assert_matches_spec("solvency", args)
    assert scval.from_address(args[0]).address == TOKEN_ID


def test_solvency_rejects_a_bad_token_and_a_malformed_result() -> None:
    with pytest.raises(escrow.InvalidArgumentError):
        make(FakeServer()).solvency("not-an-address")
    with pytest.raises(ValueError):
        make(FakeServer(read_result=scval.to_vec([scval.to_int128(1)]))).solvency(TOKEN_ID)


def test_reads_work_without_a_signer() -> None:
    server = FakeServer(read_result=scval.to_bool(False))
    make(server).is_paused()
    assert server.calls[0][1].transaction.source.account_id.startswith("GAAAA")


# ── the gate ──


def test_default_is_off_and_never_reads_version(keypair: Keypair) -> None:
    server = FakeServer(read_result=scval.to_string("99.0.0"))
    make(server, "off", keypair).release(1)
    assert simulations(server) == 0
    assert sends(server) == 1


def test_rejects_an_unknown_mode() -> None:
    with pytest.raises(escrow.InvalidArgumentError):
        make(FakeServer(), "sometimes")


@pytest.mark.parametrize("mode", ["auto", "required"])
def test_in_range_version_passes_and_is_checked_once(mode: str, keypair: Keypair) -> None:
    server = FakeServer(read_result=scval.to_string("3.1.0"))
    client = make(server, mode, keypair)
    client.release(1)
    client.refund(2)
    assert simulations(server) == 1
    assert sends(server) == 2


@pytest.mark.parametrize("mode", ["auto", "required"])
@pytest.mark.parametrize("version", ["1.9.0", "4.0.0"])
def test_out_of_range_version_blocks_the_write(mode: str, version: str, keypair: Keypair) -> None:
    server = FakeServer(read_result=scval.to_string(version))
    with pytest.raises(escrow.UnsupportedContractVersionError) as info:
        make(server, mode, keypair).release(1)
    assert info.value.version == version
    assert sends(server) == 0
    assert not any(kind == "prepare" for kind, _ in server.calls)


def test_required_missing_version_function_raises(keypair: Keypair) -> None:
    server = FakeServer(read_error=MISSING)
    with pytest.raises(escrow.VersionUnavailableError):
        make(server, "required", keypair).release(1)
    assert sends(server) == 0


def test_auto_tolerates_a_missing_version_function(keypair: Keypair) -> None:
    server = FakeServer(read_error=MISSING)
    client = make(server, "auto", keypair)
    client.release(1)
    client.refund(2)
    assert sends(server) == 2
    assert simulations(server) == 1  # the tolerated result is cached as checked


def test_auto_does_not_cache_a_transient_failure(keypair: Keypair) -> None:
    server = FakeServer(read_error="simulation: connection reset")
    client = make(server, "auto", keypair)
    client.release(1)  # lookup failed: write proceeds, nothing cached
    assert simulations(server) == 1
    assert sends(server) == 1

    server.read_error = None
    server.read_result = scval.to_string("3.0.0")
    client.release(2)  # checked now, and succeeds
    assert simulations(server) == 2
    client.release(3)  # cached: no further lookup
    assert simulations(server) == 2
    assert sends(server) == 3


def test_required_does_not_cache_a_failure(keypair: Keypair) -> None:
    server = FakeServer(read_error="simulation: connection reset")
    client = make(server, "required", keypair)
    with pytest.raises(escrow.EscrowError):
        client.release(1)
    server.read_error = None
    server.read_result = scval.to_string("2.5.0")
    client.release(1)
    assert simulations(server) == 2


def test_rejection_is_rechecked_on_the_next_write(keypair: Keypair) -> None:
    server = FakeServer(read_result=scval.to_string("5.0.0"))
    client = make(server, "auto", keypair)
    for _ in range(2):
        with pytest.raises(escrow.UnsupportedContractVersionError):
            client.release(1)
    assert simulations(server) == 2


def test_verify_contract_version_is_explicit(keypair: Keypair) -> None:
    make(FakeServer(read_result=scval.to_string("3.0.0"))).verify_contract_version()
    with pytest.raises(escrow.VersionUnavailableError):
        make(FakeServer(read_error=MISSING)).verify_contract_version()  # even in "off" mode
    with pytest.raises(escrow.UnsupportedContractVersionError):
        make(FakeServer(read_result=scval.to_string("1.0.0"))).verify_contract_version()
