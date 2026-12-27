"""Integration tests against a deployed escrow contract.

Kept out of the default pytest run. CI runs them against a local quickstart
(``.github/workflows/sdk-python.yml``); the testnet variant is run by hand.
Run it with::

    cd sdk-python
    ESCROW_INTEGRATION=1 pytest -m integration -v

By default it targets the newest testnet deployment in ``deployments.json``
with the native XLM SAC, and generates and Friendbot-funds fresh payer and
payee keypairs, so no secret is needed or ever committed. Overrides:
``ESCROW_CONTRACT_ID``, ``ESCROW_TOKEN_ID``, ``STELLAR_RPC_URL``,
``STELLAR_NETWORK_PASSPHRASE``, ``FRIENDBOT_URL`` (all optional).
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import pytest
from stellar_sdk import Keypair

import docforum_escrow as escrow
from docforum_escrow import TESTNET_PASSPHRASE, TESTNET_RPC_URL, EscrowClient, EscrowStatus

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.environ.get("ESCROW_INTEGRATION") != "1", reason="set ESCROW_INTEGRATION=1"
    ),
]

REPO = Path(__file__).resolve().parents[2]
NATIVE_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
AMOUNT = 1_000


def newest_testnet_contract() -> str:
    deployments = json.loads((REPO / "deployments.json").read_text())["deployments"]
    testnet = [d for d in deployments if d["network"] == "testnet"]
    return str(max(testnet, key=lambda d: d["deployedAt"])["contractId"])


def funded_keypair() -> Keypair:
    """A fresh Friendbot-funded keypair; retries only transient failures."""
    keypair = Keypair.random()
    base = os.environ.get("FRIENDBOT_URL", "https://friendbot.stellar.org")
    url = f"{base}?addr={urllib.parse.quote(keypair.public_key)}"
    request = urllib.request.Request(url, headers={"User-Agent": "docforum-escrow-sdk-python"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=60):
                return keypair
        except urllib.error.HTTPError as exc:
            if exc.code < 500 and exc.code != 429:
                raise RuntimeError(f"Friendbot funding failed: {exc.code}") from exc
        except urllib.error.URLError:
            pass
        time.sleep(2**attempt)
    raise RuntimeError("Friendbot funding failed after retries")


@pytest.fixture(scope="module")
def payer() -> Keypair:
    return funded_keypair()


@pytest.fixture(scope="module")
def payee() -> Keypair:
    # Must exist on-chain: a release to an unfunded account is Undeliverable (36).
    return funded_keypair()


@pytest.fixture(scope="module")
def client(payer: Keypair) -> EscrowClient:
    env = os.environ
    built = EscrowClient(
        env.get("ESCROW_CONTRACT_ID") or newest_testnet_contract(),
        rpc_url=env.get("STELLAR_RPC_URL", TESTNET_RPC_URL),
        network_passphrase=env.get("STELLAR_NETWORK_PASSPHRASE", TESTNET_PASSPHRASE),
        signer=payer,
    )
    built.check_network()
    return built


def create(client: EscrowClient, payee: Keypair, **kwargs: object) -> int:
    return client.create_escrow(
        payee=payee.public_key,
        token=os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        amount=AMOUNT,
        condition_ref="sdk-python-it",
        **kwargs,  # type: ignore[arg-type]
    ).escrow_id


def test_create_status_get_release(client: EscrowClient, payer: Keypair, payee: Keypair) -> None:
    deadline = int(time.time()) + 3_600
    escrow_id = create(client, payee, refund_after=deadline)
    assert client.get_status(escrow_id) is EscrowStatus.FUNDED

    stored = client.get_escrow(escrow_id)
    assert stored.payer == payer.public_key
    assert stored.payee == payee.public_key
    assert stored.amount == AMOUNT
    assert stored.condition_ref == "sdk-python-it"
    assert stored.releasers == (payer.public_key,)
    assert stored.threshold == 1
    assert stored.refund_after == deadline

    released = client.release(escrow_id)
    assert len(released.tx_hash) == 64
    assert client.get_status(escrow_id) is EscrowStatus.RELEASED
    with pytest.raises(escrow.NotFundedError):
        client.refund(escrow_id)


def test_unique_create_retry_recovers_original_escrow_id(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    condition_ref = f"unique-retry-{int(time.time())}"
    params = {
        "payee": payee.public_key,
        "token": os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        "amount": AMOUNT,
        "condition_ref": condition_ref,
        "unique_ref": True,
    }
    first = client.create_escrow(**params)
    assert client.get_unique_escrow(payer.public_key, condition_ref) == first.escrow_id

    # Simulate a service retry after an ambiguous response: the contract
    # rejects the duplicate deposit, and the read-only index recovers its id.
    with pytest.raises(escrow.DuplicateConditionRefError):
        client.create_escrow(**params)
    assert client.get_unique_escrow(payer.public_key, condition_ref) == first.escrow_id


def test_create_refund(client: EscrowClient, payee: Keypair) -> None:
    escrow_id = create(client, payee)
    client.refund(escrow_id)
    assert client.get_status(escrow_id) is EscrowStatus.REFUNDED
    with pytest.raises(escrow.NotFundedError):
        client.release(escrow_id)


def test_reads_without_a_signer(client: EscrowClient, payee: Keypair) -> None:
    escrow_id = create(client, payee)
    reader = EscrowClient(
        client.contract_id, network_passphrase=client.network_passphrase, server=client.server
    )
    assert reader.get_status(escrow_id) is EscrowStatus.FUNDED
    assert reader.get_escrow(escrow_id).amount == AMOUNT


def test_unknown_id_is_not_found(client: EscrowClient) -> None:
    with pytest.raises(escrow.NotFoundError):
        client.get_status(2**63)


# ── single-party amendments (issue #471) ──


def payee_client(client: EscrowClient, payee: Keypair) -> EscrowClient:
    """The same contract and RPC, signing as the payee."""
    return EscrowClient(
        client.contract_id,
        network_passphrase=client.network_passphrase,
        server=client.server,
        signer=payee,
    )


def create_with_acceptance(client: EscrowClient, payee: Keypair) -> int:
    return client.create_escrow_with_acceptance(
        payee=payee.public_key,
        token=os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        amount=AMOUNT,
        condition_ref="sdk-python-it-accept",
    ).escrow_id


def test_acceptance_accept_release(client: EscrowClient, payer: Keypair, payee: Keypair) -> None:
    escrow_id = create_with_acceptance(client, payee)
    assert client.get_escrow(escrow_id).requires_acceptance is True
    # Release waits for the payee.
    with pytest.raises(escrow.AcceptanceRequiredError):
        client.release(escrow_id)

    payee_client(client, payee).accept(escrow_id)
    assert client.get_escrow(escrow_id).accepted_at is not None
    with pytest.raises(escrow.AlreadyAcceptedError):
        client.cancel(escrow_id)

    client.top_up(escrow_id, AMOUNT)
    assert client.get_escrow(escrow_id).amount == 2 * AMOUNT
    client.release(escrow_id)
    assert client.get_status(escrow_id) is EscrowStatus.RELEASED


def test_acceptance_cancel(client: EscrowClient, payee: Keypair) -> None:
    escrow_id = create_with_acceptance(client, payee)
    client.cancel(escrow_id)
    assert client.get_status(escrow_id) is EscrowStatus.CANCELLED


def test_quorum_create_and_release_with_two_approvals(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    co_releaser = funded_keypair()
    releasers = [payer.public_key, payee.public_key, co_releaser.public_key]
    escrow_id = client.create_escrow_with_releasers(
        payee=payee.public_key,
        token=os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        amount=AMOUNT,
        condition_ref="sdk-python-it-quorum",
        releasers=releasers,
        threshold=2,
    ).escrow_id

    stored = client.get_escrow(escrow_id)
    assert stored.releasers == tuple(releasers)
    assert stored.threshold == 2

    with pytest.raises(escrow.ThresholdNotMetError):
        client.release_with_approvals(escrow_id, [payer])

    # The payer is both the envelope signer and one of the approvers.
    client.release_with_approvals(escrow_id, [payer, co_releaser])
    assert client.get_status(escrow_id) is EscrowStatus.RELEASED


def test_transfer_payee_then_release(client: EscrowClient, payer: Keypair, payee: Keypair) -> None:
    escrow_id = create(client, payee)
    # The new payee must exist on-chain to receive the release.
    new_payee = funded_keypair()
    payee_client(client, payee).transfer_payee(escrow_id, new_payee.public_key)
    assert client.get_escrow(escrow_id).payee == new_payee.public_key
    client.release(escrow_id)
    assert client.get_status(escrow_id) is EscrowStatus.RELEASED


def test_recurring_schedule_funds_two_periods_then_cancels(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    token = os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC)
    now = int(time.time())
    # first_due and period_seconds are in the past, so both periods are due at once.
    created = client.create_schedule(
        payee=payee.public_key,
        token=token,
        amount=AMOUNT,
        condition_ref="sdk-python-it-sched",
        period_seconds=30,
        total_periods=3,
        first_due=now - 300,
        refund_after_seconds=3_600,
    )
    schedule = client.get_schedule(created.schedule_id)
    assert schedule.payer == payer.public_key
    assert schedule.periods_funded == 0
    assert schedule.cancelled is False

    # Default amount: total_periods x amount. live_until_ledger is a ledger
    # sequence: ~1 000 ledgers (about 83 minutes) past the latest one.
    live_until = client.server.get_latest_ledger().sequence + 1_000
    client.approve_schedule_allowance(token, None, live_until, schedule_id=created.schedule_id)

    # fund_next is permissionless: a keeper with no tie to the schedule signs.
    keeper = EscrowClient(
        client.contract_id,
        network_passphrase=client.network_passphrase,
        server=client.server,
        signer=funded_keypair(),
    )
    first = keeper.fund_next(created.schedule_id)
    second = keeper.fund_next(created.schedule_id)
    assert first.escrow_id != second.escrow_id
    for escrow_id in (first.escrow_id, second.escrow_id):
        period = client.get_escrow(escrow_id)
        assert period.status is EscrowStatus.FUNDED
        assert period.payer == payer.public_key
        assert period.payee == payee.public_key
        assert period.amount == AMOUNT
    assert client.get_schedule(created.schedule_id).periods_funded == 2

    client.cancel_schedule(created.schedule_id)
    assert client.get_schedule(created.schedule_id).cancelled is True
    with pytest.raises(escrow.ScheduleCancelledError):
        keeper.fund_next(created.schedule_id)
    with pytest.raises(escrow.ScheduleCancelledError):
        client.cancel_schedule(created.schedule_id)
    # Period escrows already funded are independent of the cancelled schedule.
    assert client.get_status(first.escrow_id) is EscrowStatus.FUNDED


def test_event_history_created_and_released(client: EscrowClient, payee: Keypair) -> None:
    start_ledger = client.server.get_latest_ledger().sequence
    escrow_id = create(client, payee)
    client.release(escrow_id)
    events = list(client.iter_events(start_ledger=start_ledger, escrow_id=escrow_id))
    event_types = [event.type for event in events]
    assert "created" in event_types
    assert "released" in event_types


def test_streamed_escrow_withdraw_twice_and_refund(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    now = int(time.time())
    schedule = escrow.VestingSchedule(start=now - 10, end=now + 120)
    created = client.create_streamed_escrow(
        payee=payee.public_key,
        token=os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        amount=AMOUNT,
        condition_ref="sdk-python-it-stream",
        schedule=schedule,
    )
    escrow_id = created.escrow_id

    info = client.get_vesting(escrow_id)
    assert info.schedule == schedule
    assert info.total_amount == AMOUNT
    assert info.withdrawn_amount == 0

    payee_cli = payee_client(client, payee)
    first = payee_cli.withdraw(escrow_id)
    assert first.amount > 0
    assert first.tx_hash

    after_first = client.get_vesting(escrow_id)
    assert after_first.withdrawn_amount == first.amount

    # Wait for ledger timestamp to advance so more funds vest.
    time.sleep(8)
    second = payee_cli.withdraw(escrow_id)
    assert second.amount > 0
    assert second.tx_hash

    after_second = client.get_vesting(escrow_id)
    assert after_second.withdrawn_amount == first.amount + second.amount
    assert after_second.withdrawn_amount < AMOUNT

    # Wait for a later ledger to vest more than was withdrawn. Soroban
    # simulates against the latest closed ledger: refunding while claimable is
    # still 0 omits the payee transfer from the footprint, and the submitted
    # transaction then traps once more has vested.
    deadline = time.monotonic() + 60
    while client.get_vesting(escrow_id).claimable_amount == 0:
        if time.monotonic() >= deadline:
            pytest.fail("no new funds vested before refund")
        time.sleep(2)

    # Releaser (payer) refunds: the contract pays the vested but unwithdrawn
    # remainder to the payee and returns only the unvested balance.
    client.refund(escrow_id)
    assert client.get_status(escrow_id) is EscrowStatus.REFUNDED
    info_after_refund = client.get_vesting(escrow_id)
    assert info_after_refund.claimable_amount == 0
    assert info_after_refund.withdrawn_amount > after_second.withdrawn_amount


# ── bulk reads (issue #570) ──


def test_next_escrow_id_and_get_escrows_mixed_set(client: EscrowClient, payee: Keypair) -> None:
    before = client.next_escrow_id()
    funded_id = create(client, payee)
    released_id = create(client, payee)
    client.release(released_id)

    after = client.next_escrow_id()
    assert after > before
    assert after >= max(funded_id, released_id) + 1

    unknown_id = 2**63
    query_ids = [released_id, funded_id, unknown_id]

    bulk = client.get_escrows(query_ids)
    assert list(bulk.keys()) == query_ids
    assert bulk[released_id] is None
    assert isinstance(bulk[funded_id], escrow.Escrow)
    assert bulk[funded_id].amount == AMOUNT
    assert bulk[unknown_id] is None

    bulk_with_status = client.get_escrows(query_ids, with_status=True)
    assert list(bulk_with_status.keys()) == query_ids
    assert bulk_with_status[released_id] is EscrowStatus.RELEASED
    assert isinstance(bulk_with_status[funded_id], escrow.Escrow)
    assert bulk_with_status[funded_id].amount == AMOUNT
    assert bulk_with_status[unknown_id] is None


# ── pooled escrows (issue #563) ──


def test_pooled_round_funds_and_releases(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    deadline = int(time.time()) + 3_600
    escrow_id = client.create_pooled_escrow(
        payee=payee.public_key,
        token=os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        funding_target=AMOUNT,
        condition_ref="sdk-python-pooled",
        funding_deadline=deadline,
    ).escrow_id
    assert client.get_pooled(escrow_id) == escrow.PooledData(AMOUNT, deadline)
    assert client.get_contribution(escrow_id, payer.public_key) is None

    client.contribute(escrow_id, 400)
    with pytest.raises(escrow.FundingIncompleteError):
        client.release(escrow_id)
    client.contribute(escrow_id, AMOUNT - 400)
    assert client.get_contribution(escrow_id, payer.public_key) == escrow.Contribution(
        AMOUNT, False
    )
    assert client.get_contribution(escrow_id, payee.public_key) is None

    client.release(escrow_id)
    assert client.get_status(escrow_id) is EscrowStatus.RELEASED


def test_extend_deadline_then_rotate_releaser(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    releaser, replacement = funded_keypair(), funded_keypair()
    deadline = int(time.time()) + 3_600
    escrow_id = create(client, payee, releaser=releaser.public_key, refund_after=deadline)

    client.extend_refund_after(escrow_id, deadline + 600, payer=payer, releaser=releaser)
    assert client.get_escrow(escrow_id).refund_after == deadline + 600

    client.rotate_releaser(escrow_id, replacement.public_key, releaser=releaser, payer=payer)
    assert client.get_escrow(escrow_id).releasers == (replacement.public_key,)

    # One account in both roles signs once.
    own = create(client, payee, refund_after=deadline)
    client.extend_refund_after(own, deadline + 600, payer=payer, releaser=payer)
    client.rotate_releaser(own, replacement.public_key, releaser=payer, payer=payer)
    assert client.get_escrow(own).releasers == (replacement.public_key,)


def test_batch_create_twenty_then_mixed_settle(
    client: EscrowClient, payer: Keypair, payee: Keypair
) -> None:
    item = escrow.CreateItem(
        payee=payee.public_key,
        token=os.environ.get("ESCROW_TOKEN_ID", NATIVE_XLM_SAC),
        amount=AMOUNT,
        condition_ref="sdk-python-it-batch",
        releaser=payer.public_key,
    )
    created = client.create_escrows([item] * 20)
    assert len(set(created)) == 20

    release, refund = escrow.SettleAction.RELEASE, escrow.SettleAction.REFUND
    # 21 ops, so two chunks; the repeated id is already settled by then.
    ops = [(i, release if n % 2 else refund) for n, i in enumerate(created)]
    outcomes = client.settle_many([*ops, (created[0], release)])
    assert [o.ok for o in outcomes] == [True] * 20 + [False]
    assert isinstance(outcomes[-1].error, escrow.NotFundedError)
    assert client.get_status(created[0]) is EscrowStatus.REFUNDED
    assert client.get_status(created[1]) is EscrowStatus.RELEASED
