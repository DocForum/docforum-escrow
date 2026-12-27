//go:build integration

package escrow_test

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"os"
	"testing"
	"time"

	escrow "github.com/DocForum/docforum-escrow/sdk-go"
	"github.com/stellar/go-stellar-sdk/clients/rpcclient"
	"github.com/stellar/go-stellar-sdk/keypair"
)

func integrationClient(t *testing.T) *escrow.Client {
	t.Helper()
	if os.Getenv("ESCROW_INTEGRATION") != "1" {
		t.Skip("set ESCROW_INTEGRATION=1 and the STELLAR_*/ESCROW_* variables to run integration tests")
	}

	required := []string{
		"ESCROW_CONTRACT_ID",
		"ESCROW_TOKEN_ID",
		"STELLAR_RPC_URL",
		"STELLAR_NETWORK_PASSPHRASE",
		"STELLAR_SECRET_KEY",
	}
	for _, name := range required {
		if os.Getenv(name) == "" {
			t.Fatalf("%s is required when ESCROW_INTEGRATION=1", name)
		}
	}

	signer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatalf("create signer: %v", err)
	}
	client, err := escrow.New(escrow.Config{
		RPCURL:            os.Getenv("STELLAR_RPC_URL"),
		ContractID:        os.Getenv("ESCROW_CONTRACT_ID"),
		NetworkPassphrase: os.Getenv("STELLAR_NETWORK_PASSPHRASE"),
		Signer:            signer,
		PollTimeout:       2 * time.Minute,
	})
	if err != nil {
		t.Fatalf("create client: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := client.CheckNetwork(ctx); err != nil {
		t.Fatalf("check network: %v", err)
	}
	return client
}

func TestIntegrationReleaseLifecycle(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	signer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	payee := keypair.MustRandom().Address()
	amount := big.NewInt(10_000_000) // 1 XLM in stroops, held as an i128 on-chain.

	created, err := client.CreateEscrow(ctx, escrow.CreateEscrowParams{
		Payer:        signer.Address(),
		Payee:        payee,
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       amount,
		ConditionRef: fmt.Sprintf("go-sdk-release-%d", time.Now().UnixNano()),
		Releaser:     signer.Address(),
	})
	if err != nil {
		t.Fatalf("create escrow: %v", err)
	}
	// The contract's NextId counter starts at 0, so a fresh deployment really
	// does hand out escrow id 0; only the transaction hash must be non-empty.
	if created.TxHash == "" {
		t.Fatal("create escrow returned an empty transaction hash")
	}

	status, err := client.GetStatus(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get status: %v", err)
	}
	if status != escrow.EscrowStatusFunded {
		t.Fatalf("status after create = %s, want Funded", status)
	}

	stored, err := client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow: %v", err)
	}
	if stored.Payer != signer.Address() || stored.Payee != payee {
		t.Fatalf("stored parties = %s/%s, want %s/%s", stored.Payer, stored.Payee, signer.Address(), payee)
	}
	if stored.Token != os.Getenv("ESCROW_TOKEN_ID") {
		t.Fatalf("stored token = %s", stored.Token)
	}
	if stored.Amount.Cmp(amount) != 0 {
		t.Fatalf("stored amount = %s, want %s", stored.Amount, amount)
	}
	if len(stored.Releasers) != 1 || stored.Releasers[0] != signer.Address() || stored.Threshold != 1 {
		t.Fatalf("stored releasers/threshold = %v/%d", stored.Releasers, stored.Threshold)
	}
	if stored.Status != escrow.EscrowStatusFunded {
		t.Fatalf("stored status = %s, want Funded", stored.Status)
	}

	released, err := client.Release(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("release: %v", err)
	}
	if released.TxHash == "" {
		t.Fatal("release returned an empty transaction hash")
	}

	status, err = client.GetStatus(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get status after release: %v", err)
	}
	if status != escrow.EscrowStatusReleased {
		t.Fatalf("status after release = %s, want Released", status)
	}
}

func TestIntegrationRefundLifecycle(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	signer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	payee := keypair.MustRandom().Address()

	created, err := client.CreateEscrow(ctx, escrow.CreateEscrowParams{
		Payer:        signer.Address(),
		Payee:        payee,
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       big.NewInt(5_000_000),
		ConditionRef: fmt.Sprintf("go-sdk-refund-%d", time.Now().UnixNano()),
		Releaser:     signer.Address(),
	})
	if err != nil {
		t.Fatalf("create escrow: %v", err)
	}

	refunded, err := client.Refund(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if refunded.TxHash == "" {
		t.Fatal("refund returned an empty transaction hash")
	}

	status, err := client.GetStatus(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get status after refund: %v", err)
	}
	if status != escrow.EscrowStatusRefunded {
		t.Fatalf("status after refund = %s, want Refunded", status)
	}
}

func TestIntegrationTopUpAndApprovals(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	signer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	payee := keypair.MustRandom().Address()

	created, err := client.CreateEscrowWithReleasers(ctx, escrow.CreateEscrowWithReleasersParams{
		Payer:        signer.Address(),
		Payee:        payee,
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       big.NewInt(10_000_000),
		ConditionRef: fmt.Sprintf("go-sdk-approvals-%d", time.Now().UnixNano()),
		Releasers:    []string{signer.Address()},
		Threshold:    1,
	})
	if err != nil {
		t.Fatalf("create escrow with releasers: %v", err)
	}

	if _, err := client.TopUp(ctx, created.EscrowID, big.NewInt(5_000_000)); err != nil {
		t.Fatalf("top up: %v", err)
	}
	stored, err := client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow after top up: %v", err)
	}
	if want := big.NewInt(15_000_000); stored.Amount.Cmp(want) != 0 {
		t.Fatalf("amount after top up = %s, want %s", stored.Amount, want)
	}

	if _, err := client.ReleaseWithApprovals(ctx, created.EscrowID, []escrow.Signer{signer}); err != nil {
		t.Fatalf("release with approvals: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status after release with approvals: %v", err)
	} else if status != escrow.EscrowStatusReleased {
		t.Fatalf("status after release with approvals = %s, want Released", status)
	}

	refundable, err := client.CreateEscrowWithReleasers(ctx, escrow.CreateEscrowWithReleasersParams{
		Payer:        signer.Address(),
		Payee:        keypair.MustRandom().Address(),
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       big.NewInt(10_000_000),
		ConditionRef: fmt.Sprintf("go-sdk-refund-approvals-%d", time.Now().UnixNano()),
		Releasers:    []string{signer.Address()},
		Threshold:    1,
	})
	if err != nil {
		t.Fatalf("create refundable escrow: %v", err)
	}
	if _, err := client.RefundWithApprovals(ctx, refundable.EscrowID, []escrow.Signer{signer}); err != nil {
		t.Fatalf("refund with approvals: %v", err)
	}
	if status, err := client.GetStatus(ctx, refundable.EscrowID); err != nil {
		t.Fatalf("get status after refund with approvals: %v", err)
	} else if status != escrow.EscrowStatusRefunded {
		t.Fatalf("status after refund with approvals = %s, want Refunded", status)
	}
}

// contributorSigner returns the second funded identity the two-party cases
// need: the payee in the acceptance flow and one of the contributors in the
// pooled flow. Those tests skip rather than falling back to the deployer, so a
// green run always exercised a signer that is not Config.Signer.
func contributorSigner(t *testing.T) *escrow.KeypairSigner {
	t.Helper()
	secret := os.Getenv("STELLAR_CONTRIBUTOR_SECRET_KEY")
	if secret == "" {
		t.Skip("set STELLAR_CONTRIBUTOR_SECRET_KEY to run the two-party integration tests")
	}
	signer, err := escrow.NewKeypairSigner(secret, os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatalf("create contributor signer: %v", err)
	}
	return signer
}

func TestIntegrationAcceptThenRelease(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	payer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	payee := contributorSigner(t)

	created, err := client.CreateEscrowWithAcceptance(ctx, escrow.CreateEscrowWithAcceptanceParams{
		Payer:              payer.Address(),
		Payee:              payee.Address(),
		Token:              os.Getenv("ESCROW_TOKEN_ID"),
		Amount:             big.NewInt(10_000_000),
		ConditionRef:       fmt.Sprintf("go-sdk-accept-%d", time.Now().UnixNano()),
		Releaser:           payer.Address(),
		RequiresAcceptance: true,
	})
	if err != nil {
		t.Fatalf("create acceptance escrow: %v", err)
	}

	stored, err := client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow: %v", err)
	}
	if !stored.RequiresAcceptance || stored.AcceptedAt != nil {
		t.Fatalf("new escrow requires_acceptance/accepted_at = %v/%v", stored.RequiresAcceptance, stored.AcceptedAt)
	}

	// Release before the payee accepts is gated by the contract.
	if _, err := client.Release(ctx, created.EscrowID); !errors.Is(err, escrow.ErrAcceptanceRequired) {
		t.Fatalf("release before acceptance = %v, want ErrAcceptanceRequired", err)
	}

	// The payee is a different party than Config.Signer: it authorizes with
	// its own signer while the deployer account pays the fee.
	if _, err := client.Accept(ctx, created.EscrowID, payee); err != nil {
		t.Fatalf("accept: %v", err)
	}
	stored, err = client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow after accept: %v", err)
	}
	if stored.AcceptedAt == nil {
		t.Fatal("accepted_at is still unset after accept")
	}
	if _, err := client.Accept(ctx, created.EscrowID, payee); !errors.Is(err, escrow.ErrAlreadyAccepted) {
		t.Fatalf("second accept = %v, want ErrAlreadyAccepted", err)
	}

	if _, err := client.Release(ctx, created.EscrowID); err != nil {
		t.Fatalf("release after acceptance: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status: %v", err)
	} else if status != escrow.EscrowStatusReleased {
		t.Fatalf("status = %s, want Released", status)
	}
}

func TestIntegrationCancelBeforeAcceptance(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	payer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}

	created, err := client.CreateEscrowWithAcceptance(ctx, escrow.CreateEscrowWithAcceptanceParams{
		Payer:              payer.Address(),
		Payee:              keypair.MustRandom().Address(),
		Token:              os.Getenv("ESCROW_TOKEN_ID"),
		Amount:             big.NewInt(5_000_000),
		ConditionRef:       fmt.Sprintf("go-sdk-cancel-%d", time.Now().UnixNano()),
		Releaser:           payer.Address(),
		RequiresAcceptance: true,
	})
	if err != nil {
		t.Fatalf("create acceptance escrow: %v", err)
	}

	if _, err := client.Cancel(ctx, created.EscrowID, payer); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status: %v", err)
	} else if status != escrow.EscrowStatusCancelled {
		t.Fatalf("status = %s, want Cancelled", status)
	}
	// The cancelled escrow's record is reclaimed (ADR 0013); settlement lives
	// on in the Status entry.
	if _, err := client.GetEscrow(ctx, created.EscrowID); !errors.Is(err, escrow.ErrNotFound) {
		t.Fatalf("get escrow after cancel = %v, want ErrNotFound", err)
	}
	// Cancel is only for a not-yet-accepted acceptance escrow. A settled id
	// keeps its Status entry, so `load` answers NotFunded (ADR 0013) — the
	// same answer it gave before the record was reclaimed.
	if _, err := client.Cancel(ctx, created.EscrowID, payer); !errors.Is(err, escrow.ErrNotFunded) {
		t.Fatalf("second cancel = %v, want ErrNotFunded", err)
	}
}

func TestIntegrationPooledFailedRoundTwoClaims(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	creator, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	contributor := contributorSigner(t)

	// The deadline must be strictly in the future at creation, and claims
	// open only once it has passed: keep it short but leave the local
	// quickstart (and testnet) a few seconds of slack.
	deadline := uint64(time.Now().Unix()) + 15
	created, err := client.CreatePooledEscrow(ctx, escrow.CreatePooledEscrowParams{
		Creator:         creator.Address(),
		Payee:           keypair.MustRandom().Address(),
		Token:           os.Getenv("ESCROW_TOKEN_ID"),
		FundingTarget:   big.NewInt(100_000_000),
		ConditionRef:    fmt.Sprintf("go-sdk-pool-%d", time.Now().UnixNano()),
		Releaser:        creator.Address(),
		FundingDeadline: deadline,
	})
	if err != nil {
		t.Fatalf("create pooled escrow: %v", err)
	}

	pooled, err := client.GetPooled(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get pooled: %v", err)
	}
	if pooled.FundingTarget.Cmp(big.NewInt(100_000_000)) != 0 || pooled.FundingDeadline != deadline {
		t.Fatalf("pooled config = %v/%d", pooled.FundingTarget, pooled.FundingDeadline)
	}
	// A non-pooled id is distinguishable from a missing one.
	if _, err := client.GetPooled(ctx, 9_999_999_999); !errors.Is(err, escrow.ErrNotPooled) {
		t.Fatalf("get_pooled on an unknown id = %v, want ErrNotPooled", err)
	}

	if _, err := client.Contribute(ctx, created.EscrowID, creator, big.NewInt(40_000_000)); err != nil {
		t.Fatalf("creator contributes: %v", err)
	}
	if _, err := client.Contribute(ctx, created.EscrowID, contributor, big.NewInt(50_000_000)); err != nil {
		t.Fatalf("contributor contributes: %v", err)
	}
	if _, err := client.Contribute(ctx, created.EscrowID, creator, big.NewInt(99_000_000)); !errors.Is(err, escrow.ErrFundingTargetReached) {
		t.Fatalf("overfunding = %v, want ErrFundingTargetReached", err)
	}

	// Claims are closed before the deadline.
	if _, err := client.ClaimRefund(ctx, created.EscrowID, creator); !errors.Is(err, escrow.ErrRefundNotOpen) {
		t.Fatalf("claim before the deadline = %v, want ErrRefundNotOpen", err)
	}
	// An address with no record is distinguishable from a zero contribution:
	// the Option is None, not an error.
	record, err := client.GetContribution(ctx, created.EscrowID, keypair.MustRandom().Address())
	if err != nil {
		t.Fatalf("get contribution for a non-contributor: %v", err)
	}
	if record != nil {
		t.Fatalf("non-contributor record = %#v, want nil", record)
	}

	for uint64(time.Now().Unix()) <= deadline+3 {
		time.Sleep(time.Second)
	}

	if _, err := client.ClaimRefund(ctx, created.EscrowID, contributor); err != nil {
		t.Fatalf("contributor claim: %v", err)
	}
	if _, err := client.ClaimRefund(ctx, created.EscrowID, creator); err != nil {
		t.Fatalf("creator claim: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status: %v", err)
	} else if status != escrow.EscrowStatusRefunded {
		t.Fatalf("status after the final claim = %s, want Refunded", status)
	}
	for _, who := range []string{creator.Address(), contributor.Address()} {
		record, err := client.GetContribution(ctx, created.EscrowID, who)
		if err != nil {
			t.Fatalf("get contribution for %s: %v", who, err)
		}
		if record == nil || !record.Refunded {
			t.Fatalf("contribution for %s = %#v, want refunded", who, record)
		}
	}
	if _, err := client.ClaimRefund(ctx, created.EscrowID, contributor); !errors.Is(err, escrow.ErrAlreadyRefunded) {
		t.Fatalf("second claim = %v, want ErrAlreadyRefunded", err)
	}
}

func TestIntegrationPooledReleaseDeadlineAndCloseFailedRound(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	creator, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}

	fundingDeadline := uint64(time.Now().Unix()) + 15
	releaseDeadline := fundingDeadline + 120
	created, err := client.CreatePooledEscrow(ctx, escrow.CreatePooledEscrowParams{
		Creator:         creator.Address(),
		Payee:           keypair.MustRandom().Address(),
		Token:           os.Getenv("ESCROW_TOKEN_ID"),
		FundingTarget:   big.NewInt(50_000_000),
		ConditionRef:    fmt.Sprintf("go-sdk-pool-rd-%d", time.Now().UnixNano()),
		Releaser:        creator.Address(),
		FundingDeadline: fundingDeadline,
		ReleaseDeadline: &releaseDeadline,
	})
	if err != nil {
		t.Fatalf("create pooled escrow with release deadline: %v", err)
	}

	pooled, err := client.GetPooled(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get pooled: %v", err)
	}
	if pooled.ReleaseDeadline == nil || *pooled.ReleaseDeadline != releaseDeadline {
		t.Fatalf("release deadline = %v, want %d", pooled.ReleaseDeadline, releaseDeadline)
	}

	// Invalid release deadline (<= funding deadline) is rejected by the contract.
	badReleaseDeadline := fundingDeadline
	if _, err := client.CreatePooledEscrow(ctx, escrow.CreatePooledEscrowParams{
		Creator:         creator.Address(),
		Payee:           keypair.MustRandom().Address(),
		Token:           os.Getenv("ESCROW_TOKEN_ID"),
		FundingTarget:   big.NewInt(50_000_000),
		ConditionRef:    fmt.Sprintf("go-sdk-pool-bad-rd-%d", time.Now().UnixNano()),
		Releaser:        creator.Address(),
		FundingDeadline: fundingDeadline + 60,
		ReleaseDeadline: &badReleaseDeadline,
	}); !errors.Is(err, escrow.ErrInvalidReleaseDeadline) {
		t.Fatalf("invalid release deadline = %v, want ErrInvalidReleaseDeadline", err)
	}

	// Zero-contribution failed round can be closed permissionlessly after fundingDeadline.
	for uint64(time.Now().Unix()) <= fundingDeadline+3 {
		time.Sleep(time.Second)
	}
	if _, err := client.CloseFailedRound(ctx, created.EscrowID); err != nil {
		t.Fatalf("close failed round: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status after close: %v", err)
	} else if status != escrow.EscrowStatusRefunded {
		t.Fatalf("status after close = %s, want Refunded", status)
	}
}

func TestIntegrationPooledQuorumEscrow(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	creator, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	contributor := contributorSigner(t)

	deadline := uint64(time.Now().Unix()) + 120
	created, err := client.CreatePooledQuorumEscrow(ctx, escrow.CreatePooledQuorumEscrowParams{
		Creator:         creator.Address(),
		Payee:           keypair.MustRandom().Address(),
		Token:           os.Getenv("ESCROW_TOKEN_ID"),
		FundingTarget:   big.NewInt(50_000_000),
		ConditionRef:    fmt.Sprintf("go-sdk-pool-quorum-%d", time.Now().UnixNano()),
		Releasers:       []string{creator.Address(), contributor.Address()},
		Threshold:       2,
		FundingDeadline: deadline,
	})
	if err != nil {
		t.Fatalf("create pooled quorum escrow: %v", err)
	}

	stored, err := client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow: %v", err)
	}
	if len(stored.Releasers) != 2 || stored.Threshold != 2 {
		t.Fatalf("quorum config = %d releasers / threshold %d, want 2/2", len(stored.Releasers), stored.Threshold)
	}

	if _, err := client.Contribute(ctx, created.EscrowID, creator, big.NewInt(50_000_000)); err != nil {
		t.Fatalf("contribute full target: %v", err)
	}
	if _, err := client.ReleaseWithApprovals(ctx, created.EscrowID, []escrow.Signer{creator, contributor}); err != nil {
		t.Fatalf("release pooled quorum escrow: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status: %v", err)
	} else if status != escrow.EscrowStatusReleased {
		t.Fatalf("status = %s, want Released", status)
	}
}

func TestIntegrationBatchCreateAndSettle(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	payer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	// The payees are fresh addresses, so each payout must cover the SAC's
	// 1 XLM minimum for creating the destination account — below it the
	// release transfer fails and the whole batch reverts as Undeliverable.
	payees := []string{keypair.MustRandom().Address(), keypair.MustRandom().Address()}
	refundAfter := uint64(time.Now().Unix()) + 3_600

	created, err := client.CreateEscrows(ctx, escrow.CreateEscrowsParams{
		Payer: payer.Address(),
		Items: []escrow.CreateItem{
			{Payee: payees[0], Token: os.Getenv("ESCROW_TOKEN_ID"), Amount: big.NewInt(10_000_000), ConditionRef: fmt.Sprintf("go-sdk-batch-a-%d", time.Now().UnixNano()), Releaser: payer.Address()},
			{Payee: payees[1], Token: os.Getenv("ESCROW_TOKEN_ID"), Amount: big.NewInt(20_000_000), ConditionRef: fmt.Sprintf("go-sdk-batch-b-%d", time.Now().UnixNano()), Releaser: payer.Address(), RefundAfter: &refundAfter},
		},
	})
	if err != nil {
		t.Fatalf("create escrows: %v", err)
	}
	if len(created.EscrowIDs) != 2 || len(created.TxHashes) != 1 {
		t.Fatalf("create result = %d ids / %d tx hashes, want 2/1", len(created.EscrowIDs), len(created.TxHashes))
	}
	// The batch's CreateItem maps reach the contract as written: same order
	// as the input, with refund_after carrying the option.
	for i, want := range []struct {
		payee    string
		amount   int64
		refunded bool
	}{
		{payee: payees[0], amount: 10_000_000},
		{payee: payees[1], amount: 20_000_000, refunded: true},
	} {
		stored, err := client.GetEscrow(ctx, created.EscrowIDs[i])
		if err != nil {
			t.Fatalf("get escrow %d: %v", i, err)
		}
		if stored.Payee != want.payee || stored.Amount.Cmp(big.NewInt(want.amount)) != 0 {
			t.Fatalf("escrow %d stored %s/%s, want %s/%d", i, stored.Payee, stored.Amount, want.payee, want.amount)
		}
		if (stored.RefundAfter != nil) != want.refunded {
			t.Fatalf("escrow %d refund_after = %v, want set = %t", i, stored.RefundAfter, want.refunded)
		}
	}

	settled, err := client.SettleMany(ctx, []escrow.SettleOp{
		{EscrowID: created.EscrowIDs[0], Action: escrow.SettleRelease},
		{EscrowID: created.EscrowIDs[1], Action: escrow.SettleRelease},
		{EscrowID: created.EscrowIDs[1], Action: escrow.SettleRefund}, // already settled
	})
	if err != nil {
		t.Fatalf("settle many: %v", err)
	}
	if len(settled.Results) != 3 {
		t.Fatalf("settle results = %d, want 3", len(settled.Results))
	}
	if !settled.Results[0].OK() || !settled.Results[1].OK() {
		t.Fatalf("first two ops failed: %v / %v", settled.Results[0].Err, settled.Results[1].Err)
	}
	if !errors.Is(settled.Results[2].Err, escrow.ErrNotFunded) {
		t.Fatalf("third op = %v, want ErrNotFunded", settled.Results[2].Err)
	}
	for _, id := range created.EscrowIDs {
		if status, err := client.GetStatus(ctx, id); err != nil {
			t.Fatalf("get status for %d: %v", id, err)
		} else if status != escrow.EscrowStatusReleased {
			t.Fatalf("status for %d = %s, want Released", id, status)
		}
	}
}

func TestIntegrationUnknownEscrowIsNotFound(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	_, err := client.GetStatus(ctx, 9_999_999_999)
	if err == nil {
		t.Fatal("GetStatus on an unknown id succeeded")
	}
	if !errors.Is(err, escrow.ErrNotFound) {
		t.Fatalf("unknown escrow error = %v, want ErrNotFound", err)
	}
	var contractErr *escrow.ContractError
	if !errors.As(err, &contractErr) || contractErr.Code != 1 {
		t.Fatalf("errors.As did not expose contract code 1: %v", err)
	}
}

func TestIntegrationUniqueCreateRetryRecoversEscrowID(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	signer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	conditionRef := fmt.Sprintf("go-sdk-unique-retry-%d", time.Now().UnixNano())
	params := escrow.CreateEscrowParams{
		Payer:        signer.Address(),
		Payee:        keypair.MustRandom().Address(),
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       big.NewInt(10_000_000),
		ConditionRef: conditionRef,
		Releaser:     signer.Address(),
		UniqueRef:    true,
	}

	created, err := client.CreateEscrow(ctx, params)
	if err != nil {
		t.Fatalf("first unique create: %v", err)
	}
	if created.TxHash == "" {
		t.Fatal("first unique create returned an empty transaction hash")
	}
	if _, err := client.CreateEscrow(ctx, params); !errors.Is(err, escrow.ErrDuplicateConditionRef) {
		t.Fatalf("retry error = %v, want ErrDuplicateConditionRef", err)
	}

	recovered, err := client.GetUniqueEscrow(ctx, signer.Address(), conditionRef)
	if err != nil {
		t.Fatalf("lookup unique escrow: %v", err)
	}
	if recovered == nil || *recovered != created.EscrowID {
		t.Fatalf("recovered id = %v, want %d", recovered, created.EscrowID)
	}
}

// TestIntegrationStreamedWithdrawTwiceThenRefund creates a stream that is
// already vesting, withdraws twice, then has the releaser refund the rest.
func TestIntegrationStreamedWithdrawTwiceThenRefund(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()

	payer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	payee := contributorSigner(t)
	total := big.NewInt(100_000_000)
	now := uint64(time.Now().Unix())

	created, err := client.CreateStreamedEscrow(ctx, escrow.CreateStreamedEscrowParams{
		Payer:        payer.Address(),
		Payee:        payee.Address(),
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       total,
		ConditionRef: fmt.Sprintf("go-sdk-stream-%d", time.Now().UnixNano()),
		Releaser:     payer.Address(),
		// Started a minute ago and ending in an hour: some amount is
		// claimable immediately and more accrues every second.
		Schedule: escrow.VestingSchedule{Start: now - 60, End: now + 3600},
	})
	if err != nil {
		t.Fatalf("create streamed escrow: %v", err)
	}

	info, err := client.GetVesting(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get vesting: %v", err)
	}
	if info.TotalAmount.Cmp(total) != 0 || info.WithdrawnAmount.Sign() != 0 || info.ClaimableAmount.Sign() <= 0 {
		t.Fatalf("new stream vesting = total %s withdrawn %s claimable %s", info.TotalAmount, info.WithdrawnAmount, info.ClaimableAmount)
	}

	first, err := client.Withdraw(ctx, created.EscrowID, payee)
	if err != nil {
		t.Fatalf("first withdraw: %v", err)
	}
	if first.Amount.Sign() <= 0 || first.TxHash == "" {
		t.Fatalf("first withdraw = %+v", first)
	}

	// Another ledger or two of vesting makes a second withdrawal positive.
	time.Sleep(15 * time.Second)
	second, err := client.Withdraw(ctx, created.EscrowID, payee)
	if err != nil {
		t.Fatalf("second withdraw: %v", err)
	}
	if second.Amount.Sign() <= 0 {
		t.Fatalf("second withdraw amount = %s, want > 0", second.Amount)
	}

	// Someone other than the payee cannot withdraw.
	if _, err := client.Withdraw(ctx, created.EscrowID, nil); !errors.Is(err, escrow.ErrUnauthorized) {
		t.Fatalf("withdraw by non-payee = %v, want ErrUnauthorized", err)
	}

	withdrawn := new(big.Int).Add(first.Amount, second.Amount)
	info, err = client.GetVesting(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get vesting after withdrawals: %v", err)
	}
	if info.WithdrawnAmount.Cmp(withdrawn) != 0 {
		t.Fatalf("withdrawn = %s, want %s", info.WithdrawnAmount, withdrawn)
	}

	// Let the ledger clock move past the second withdrawal first. A refund pays
	// the payee whatever has vested since the last withdrawal, and Soroban
	// simulates against the latest closed ledger: if that is still the ledger
	// of the withdrawal, nothing new has vested, the simulation records no
	// payee transfer, and the transaction then traps on its footprint once a
	// later ledger has vested more.
	time.Sleep(15 * time.Second)
	if _, err := client.Refund(ctx, created.EscrowID); err != nil {
		t.Fatalf("refund: %v", err)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status: %v", err)
	} else if status != escrow.EscrowStatusRefunded {
		t.Fatalf("status = %s, want Refunded", status)
	}
	// A settled stream stays readable, with nothing left to claim.
	info, err = client.GetVesting(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get vesting after refund: %v", err)
	}
	// The refund pays the payee what vested since their last withdrawal, and
	// the contract records that payout as withdrawn, so the total grows but
	// never past the amount locked.
	if info.ClaimableAmount.Sign() != 0 || info.WithdrawnAmount.Cmp(withdrawn) <= 0 || info.WithdrawnAmount.Cmp(total) > 0 {
		t.Fatalf("settled stream claimable %s withdrawn %s", info.ClaimableAmount, info.WithdrawnAmount)
	}
	if _, err := client.Withdraw(ctx, created.EscrowID, payee); !errors.Is(err, escrow.ErrNotFunded) {
		t.Fatalf("withdraw after refund = %v, want ErrNotFunded", err)
	}
}

// TestIntegrationRecurringScheduleTwoPeriods creates a 2-period recurring
// schedule as the payer, approves a SEP-41 allowance for both periods, funds
// both periods from a separate keeper account (proving FundNext needs only a
// fee payer), verifies ErrScheduleTooEarly before period 2 is due and
// ErrScheduleComplete after all periods are funded, and tests CancelSchedule
// on a second schedule.
func TestIntegrationRecurringScheduleTwoPeriods(t *testing.T) {
	payerClient := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()

	payer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	keeper := contributorSigner(t)
	keeperClient, err := escrow.New(escrow.Config{
		RPCURL:            os.Getenv("STELLAR_RPC_URL"),
		ContractID:        os.Getenv("ESCROW_CONTRACT_ID"),
		NetworkPassphrase: os.Getenv("STELLAR_NETWORK_PASSPHRASE"),
		Signer:            keeper,
		PollTimeout:       2 * time.Minute,
	})
	if err != nil {
		t.Fatalf("create keeper client: %v", err)
	}
	t.Cleanup(func() { _ = keeperClient.Close() })

	rpc := rpcclient.NewClient(os.Getenv("STELLAR_RPC_URL"), nil)
	t.Cleanup(func() { _ = rpc.Close() })
	latest, err := rpc.GetLatestLedger(ctx)
	if err != nil {
		t.Fatalf("get latest ledger: %v", err)
	}

	tokenID := os.Getenv("ESCROW_TOKEN_ID")
	payee := keypair.MustRandom().Address()
	periodAmount := big.NewInt(10_000_000) // 1 XLM per period
	periodSeconds := uint64(15)
	refundWindow := uint64(3_600)
	firstDue := uint64(time.Now().Unix())

	created, err := payerClient.CreateSchedule(ctx, escrow.CreateScheduleParams{
		Payer:              payer.Address(),
		Payee:              payee,
		Token:              tokenID,
		Amount:             periodAmount,
		ConditionRef:       fmt.Sprintf("go-sdk-sched-%d", time.Now().UnixNano()),
		Releaser:           payer.Address(),
		RefundAfterSeconds: &refundWindow,
		PeriodSeconds:      periodSeconds,
		TotalPeriods:       2,
		FirstDue:           firstDue,
	})
	if err != nil {
		t.Fatalf("create schedule: %v", err)
	}
	if created.TxHash == "" {
		t.Fatal("create schedule returned empty tx hash")
	}

	sched, err := payerClient.GetSchedule(ctx, created.ScheduleID)
	if err != nil {
		t.Fatalf("get schedule: %v", err)
	}
	if sched.Payer != payer.Address() || sched.Payee != payee || sched.TotalPeriods != 2 ||
		sched.PeriodsFunded != 0 || sched.Cancelled || sched.NextDue != firstDue ||
		sched.RefundAfterSeconds == nil || *sched.RefundAfterSeconds != refundWindow {
		t.Fatalf("initial schedule = %+v", *sched)
	}

	// Approve enough allowance for both periods with a safe ledger expiration.
	totalAllowance := new(big.Int).Mul(periodAmount, big.NewInt(2))
	if _, err := payerClient.ApproveScheduleAllowance(ctx, tokenID, totalAllowance, latest.Sequence+1_000); err != nil {
		t.Fatalf("approve schedule allowance: %v", err)
	}

	// Period 1: funded by the separate keeper account (fee payer only).
	escrow1, err := keeperClient.FundNext(ctx, created.ScheduleID)
	if err != nil {
		t.Fatalf("fund period 1: %v", err)
	}
	if escrow1.TxHash == "" {
		t.Fatal("fund period 1 returned empty tx hash")
	}
	if status, err := keeperClient.GetStatus(ctx, escrow1.EscrowID); err != nil {
		t.Fatalf("get status period 1: %v", err)
	} else if status != escrow.EscrowStatusFunded {
		t.Fatalf("period 1 status = %s, want Funded", status)
	}
	sched, err = keeperClient.GetSchedule(ctx, created.ScheduleID)
	if err != nil {
		t.Fatalf("get schedule after period 1: %v", err)
	}
	if sched.PeriodsFunded != 1 || sched.NextDue != firstDue+periodSeconds {
		t.Fatalf("schedule after period 1 = periods_funded=%d next_due=%d, want 1/%d", sched.PeriodsFunded, sched.NextDue, firstDue+periodSeconds)
	}

	// Funding again before periodSeconds elapses must yield ErrScheduleTooEarly.
	if _, err := keeperClient.FundNext(ctx, created.ScheduleID); !errors.Is(err, escrow.ErrScheduleTooEarly) {
		t.Fatalf("early fund_next = %v, want ErrScheduleTooEarly", err)
	} else if escrow.IsScheduleTerminal(err) {
		t.Fatal("ErrScheduleTooEarly reported as terminal")
	}

	// Wait for period 2 to become due, then fund it.
	for uint64(time.Now().Unix()) <= sched.NextDue+3 {
		time.Sleep(time.Second)
	}
	escrow2, err := keeperClient.FundNext(ctx, created.ScheduleID)
	if err != nil {
		t.Fatalf("fund period 2: %v", err)
	}
	if escrow2.EscrowID == escrow1.EscrowID {
		t.Fatalf("period 2 reused period 1 escrow id %d", escrow1.EscrowID)
	}
	sched, err = keeperClient.GetSchedule(ctx, created.ScheduleID)
	if err != nil {
		t.Fatalf("get schedule after period 2: %v", err)
	}
	if sched.PeriodsFunded != 2 {
		t.Fatalf("periods_funded after period 2 = %d, want 2", sched.PeriodsFunded)
	}

	// A third call after all periods are funded must yield ErrScheduleComplete.
	if _, err := keeperClient.FundNext(ctx, created.ScheduleID); !errors.Is(err, escrow.ErrScheduleComplete) {
		t.Fatalf("fund_next after completion = %v, want ErrScheduleComplete", err)
	} else if !escrow.IsScheduleTerminal(err) {
		t.Fatal("ErrScheduleComplete not reported as terminal")
	}

	// CancelSchedule marks a schedule cancelled so subsequent FundNext returns ErrScheduleCancelled.
	toCancel, err := payerClient.CreateSchedule(ctx, escrow.CreateScheduleParams{
		Payer:         payer.Address(),
		Payee:         payee,
		Token:         tokenID,
		Amount:        periodAmount,
		ConditionRef:  fmt.Sprintf("go-sdk-sched-cancel-%d", time.Now().UnixNano()),
		Releaser:      payer.Address(),
		PeriodSeconds: 60,
		TotalPeriods:  2,
		FirstDue:      firstDue,
	})
	if err != nil {
		t.Fatalf("create cancelable schedule: %v", err)
	}
	if _, err := payerClient.CancelSchedule(ctx, toCancel.ScheduleID); err != nil {
		t.Fatalf("cancel schedule: %v", err)
	}
	cancelled, err := payerClient.GetSchedule(ctx, toCancel.ScheduleID)
	if err != nil {
		t.Fatalf("get cancelled schedule: %v", err)
	}
	if !cancelled.Cancelled {
		t.Fatal("expected schedule.Cancelled == true")
	}
	if _, err := keeperClient.FundNext(ctx, toCancel.ScheduleID); !errors.Is(err, escrow.ErrScheduleCancelled) {
		t.Fatalf("fund_next on cancelled schedule = %v, want ErrScheduleCancelled", err)
	} else if !escrow.IsScheduleTerminal(err) {
		t.Fatal("ErrScheduleCancelled not reported as terminal")
	}
}

func TestIntegrationBulkReadsNextIDAndAllowedTokens(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	signer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.GetAllowedTokens(ctx); err != nil {
		t.Fatalf("get allowed tokens: %v", err)
	}

	before, err := client.NextEscrowID(ctx)
	if err != nil {
		t.Fatalf("next escrow id before create: %v", err)
	}

	payee := keypair.MustRandom().Address()
	amount := big.NewInt(10_000_000)
	created, err := client.CreateEscrow(ctx, escrow.CreateEscrowParams{
		Payer:        signer.Address(),
		Payee:        payee,
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       amount,
		ConditionRef: fmt.Sprintf("go-sdk-bulk-%d", time.Now().UnixNano()),
		Releaser:     signer.Address(),
	})
	if err != nil {
		t.Fatalf("create escrow: %v", err)
	}

	after, err := client.NextEscrowID(ctx)
	if err != nil {
		t.Fatalf("next escrow id after create: %v", err)
	}
	if after <= before {
		t.Fatalf("next escrow id did not advance: before=%d after=%d", before, after)
	}

	const unknownID uint64 = 9_999_999_999
	got, err := client.GetEscrows(ctx, []uint64{created.EscrowID, unknownID, created.EscrowID})
	if err != nil {
		t.Fatalf("get escrows: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("len(got) = %d, want 2", len(got))
	}
	if got[created.EscrowID] == nil || got[created.EscrowID].Amount.Cmp(amount) != 0 || got[created.EscrowID].Payee != payee {
		t.Fatalf("got[%d] = %+v, want amount %s / payee %s", created.EscrowID, got[created.EscrowID], amount, payee)
	}
	if entry, ok := got[unknownID]; !ok || entry != nil {
		t.Fatalf("got[%d] = %+v (present=%t), want nil entry", unknownID, entry, ok)
	}

	if _, err := client.Release(ctx, created.EscrowID); err != nil {
		t.Fatalf("release: %v", err)
	}
	afterSettle, err := client.GetEscrows(ctx, []uint64{created.EscrowID})
	if err != nil {
		t.Fatalf("get escrows after release: %v", err)
	}
	if entry, ok := afterSettle[created.EscrowID]; !ok || entry != nil {
		t.Fatalf("reclaimed escrow %d = %+v (present=%t), want nil", created.EscrowID, entry, ok)
	}
	if status, err := client.GetStatus(ctx, created.EscrowID); err != nil {
		t.Fatalf("get status after release: %v", err)
	} else if status != escrow.EscrowStatusReleased {
		t.Fatalf("status = %s, want Released", status)
	}
}

func TestIntegrationExtendRefundAfterAndRotateReleaser(t *testing.T) {
	client := integrationClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	payer, err := escrow.NewKeypairSigner(os.Getenv("STELLAR_SECRET_KEY"), os.Getenv("STELLAR_NETWORK_PASSPHRASE"))
	if err != nil {
		t.Fatal(err)
	}
	otherReleaser := contributorSigner(t)
	payee := keypair.MustRandom().Address()

	initialDeadline := uint64(time.Now().Unix()) + 3_600
	created, err := client.CreateEscrow(ctx, escrow.CreateEscrowParams{
		Payer:        payer.Address(),
		Payee:        payee,
		Token:        os.Getenv("ESCROW_TOKEN_ID"),
		Amount:       big.NewInt(10_000_000),
		ConditionRef: fmt.Sprintf("go-sdk-amend-%d", time.Now().UnixNano()),
		Releaser:     payer.Address(),
		RefundAfter:  &initialDeadline,
	})
	if err != nil {
		t.Fatalf("create escrow: %v", err)
	}

	// Same address in both roles (payer == releaser) needs one signature (#287).
	extendedOnce := initialDeadline + 600
	if _, err := client.ExtendRefundAfter(ctx, created.EscrowID, extendedOnce, payer, payer); err != nil {
		t.Fatalf("extend_refund_after (same address): %v", err)
	}
	stored, err := client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow after first extend: %v", err)
	}
	if stored.RefundAfter == nil || *stored.RefundAfter != extendedOnce {
		t.Fatalf("refund_after = %v, want %d", stored.RefundAfter, extendedOnce)
	}
	if _, err := client.ExtendRefundAfter(ctx, created.EscrowID, extendedOnce, payer, payer); !errors.Is(err, escrow.ErrInvalidRefundExtension) {
		t.Fatalf("non-later deadline = %v, want ErrInvalidRefundExtension", err)
	}

	// Rotate releaser from payer to otherReleaser (same address in both roles, #287).
	if _, err := client.RotateReleaser(ctx, created.EscrowID, otherReleaser.Address(), payer, payer); err != nil {
		t.Fatalf("rotate_releaser (same address): %v", err)
	}
	stored, err = client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow after first rotate: %v", err)
	}
	if len(stored.Releasers) != 1 || stored.Releasers[0] != otherReleaser.Address() {
		t.Fatalf("releasers = %v, want [%s]", stored.Releasers, otherReleaser.Address())
	}

	// Two distinct signers: payer and otherReleaser both authorize extend_refund_after.
	extendedTwice := extendedOnce + 600
	if _, err := client.ExtendRefundAfter(ctx, created.EscrowID, extendedTwice, payer, otherReleaser); err != nil {
		t.Fatalf("extend_refund_after (two signers): %v", err)
	}
	stored, err = client.GetEscrow(ctx, created.EscrowID)
	if err != nil {
		t.Fatalf("get escrow after second extend: %v", err)
	}
	if stored.RefundAfter == nil || *stored.RefundAfter != extendedTwice {
		t.Fatalf("refund_after = %v, want %d", stored.RefundAfter, extendedTwice)
	}

	// Rotating to the payee is rejected by the contract with ErrInvalidReleaser.
	if _, err := client.RotateReleaser(ctx, created.EscrowID, payee, otherReleaser, payer); !errors.Is(err, escrow.ErrInvalidReleaser) {
		t.Fatalf("rotate to payee = %v, want ErrInvalidReleaser", err)
	}

	// Two distinct signers: rotate back to payer, then release.
	if _, err := client.RotateReleaser(ctx, created.EscrowID, payer.Address(), otherReleaser, payer); err != nil {
		t.Fatalf("rotate_releaser (two signers): %v", err)
	}
	if _, err := client.Release(ctx, created.EscrowID); err != nil {
		t.Fatalf("release after rotation: %v", err)
	}
}
