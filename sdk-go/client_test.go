package escrow

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/big"
	"reflect"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stellar/go-stellar-sdk/clients/rpcclient"
	"github.com/stellar/go-stellar-sdk/keypair"
	"github.com/stellar/go-stellar-sdk/network"
	protocol "github.com/stellar/go-stellar-sdk/protocols/rpc"
	"github.com/stellar/go-stellar-sdk/strkey"
	"github.com/stellar/go-stellar-sdk/txnbuild"
	"github.com/stellar/go-stellar-sdk/xdr"
)

func TestNewValidatesConfig(t *testing.T) {
	if _, err := New(Config{}); !errors.Is(err, ErrInvalidContractID) {
		t.Fatalf("empty contract id error = %v", err)
	}
	if _, err := New(Config{ContractID: "GNOTACONTRACT"}); !errors.Is(err, ErrInvalidContractID) {
		t.Fatalf("invalid contract id error = %v", err)
	}
	if _, err := New(Config{ContractID: testContractID, NetworkPassphrase: network.PublicNetworkPassphrase}); !errors.Is(err, ErrNetworkMismatch) {
		t.Fatalf("mainnet error = %v", err)
	}
	if _, err := New(Config{ContractID: testContractID, RPCURL: "://bad"}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("bad rpc url error = %v", err)
	}

	client, err := New(Config{ContractID: testContractID})
	if err != nil {
		t.Fatal(err)
	}
	if client.ContractID() != testContractID {
		t.Fatalf("ContractID() = %q", client.ContractID())
	}
	if client.networkPassphrase != network.TestNetworkPassphrase {
		t.Fatalf("default passphrase = %q", client.networkPassphrase)
	}

	if _, err := client.GetStatus(context.Background(), 1); !errors.Is(err, ErrSignerRequired) {
		t.Fatalf("GetStatus without signer error = %v", err)
	}
}

func TestKeypairSignerSignsEnvelope(t *testing.T) {
	kp := keypair.MustRandom()
	signer, err := NewKeypairSigner(kp.Seed(), network.TestNetworkPassphrase)
	if err != nil {
		t.Fatal(err)
	}
	if signer.Address() != kp.Address() {
		t.Fatalf("Address() = %q, want %q", signer.Address(), kp.Address())
	}

	contractAddress, err := parseScAddress(testContractID)
	if err != nil {
		t.Fatal(err)
	}
	op := txnbuild.InvokeHostFunction{
		HostFunction: xdr.HostFunction{
			Type: xdr.HostFunctionTypeHostFunctionTypeInvokeContract,
			InvokeContract: &xdr.InvokeContractArgs{
				ContractAddress: contractAddress,
				FunctionName:    "get_status",
				Args:            []xdr.ScVal{scvU64(1)},
			},
		},
	}
	tx, err := txnbuild.NewTransaction(txnbuild.TransactionParams{
		SourceAccount:        &txnbuild.SimpleAccount{AccountID: kp.Address(), Sequence: 1},
		IncrementSequenceNum: true,
		Operations:           []txnbuild.Operation{&op},
		BaseFee:              txnbuild.MinBaseFee,
		Preconditions:        txnbuild.Preconditions{TimeBounds: txnbuild.NewTimeout(30)},
	})
	if err != nil {
		t.Fatal(err)
	}
	unsigned, err := tx.Base64()
	if err != nil {
		t.Fatal(err)
	}
	signed, err := signer.SignTransaction(context.Background(), unsigned)
	if err != nil {
		t.Fatal(err)
	}

	var envelope xdr.TransactionEnvelope
	if err := xdr.SafeUnmarshalBase64(signed, &envelope); err != nil {
		t.Fatal(err)
	}
	if len(envelope.V1.Signatures) != 1 {
		t.Fatalf("signatures = %d, want 1", len(envelope.V1.Signatures))
	}
	hash, err := network.HashTransactionInEnvelope(envelope, network.TestNetworkPassphrase)
	if err != nil {
		t.Fatal(err)
	}
	if err := kp.Verify(hash[:], envelope.V1.Signatures[0].Signature); err != nil {
		t.Fatalf("signature verification failed: %v", err)
	}
}

func TestCreateEscrowArgsSingleReleaser(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	amount := big.NewInt(12_345_678)
	deadline := uint64(1_900_000_000)
	refundTo := keypair.MustRandom().Address()

	args, err := createEscrowArgs(payer, payee, testContractID, amount, "ref-1", []string{releaser}, 1, &deadline, &refundTo, true, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 11 {
		t.Fatalf("arg count = %d, want 11", len(args))
	}
	decodedAmount, err := decodeI128(args[3])
	if err != nil || decodedAmount.Cmp(amount) != 0 {
		t.Fatalf("amount arg = %v, %v", decodedAmount, err)
	}
	if decoded, err := decodeString(args[4]); err != nil || decoded != "ref-1" {
		t.Fatalf("condition ref = %q, %v", decoded, err)
	}
	if decoded, err := decodeAddress(args[5]); err != nil || decoded != releaser {
		t.Fatalf("releaser = %q, %v", decoded, err)
	}
	if decoded, err := decodeOptionU64(args[6]); err != nil || decoded == nil || *decoded != deadline {
		t.Fatalf("refund after = %v, %v", decoded, err)
	}
	if decoded, err := decodeBool(args[7]); err != nil || !decoded {
		t.Fatalf("notify payee = %v, %v", decoded, err)
	}
	if decoded, err := decodeOptionAddress(args[8]); err != nil || decoded == nil || *decoded != refundTo {
		t.Fatalf("refund to = %v, %v", decoded, err)
	}
}

func TestCreateEscrowArgsQuorum(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releasers := []string{keypair.MustRandom().Address(), keypair.MustRandom().Address()}
	args, err := createEscrowArgs(payer, payee, testContractID, big.NewInt(1), "", releasers, 2, nil, nil, false, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 10 {
		t.Fatalf("arg count = %d, want 10", len(args))
	}
	values, err := decodeVec(args[5])
	if err != nil || len(values) != 2 {
		t.Fatalf("releasers = %d, %v", len(values), err)
	}
	if threshold, err := decodeU32(args[6]); err != nil || threshold != 2 {
		t.Fatalf("threshold = %d, %v", threshold, err)
	}
	if decoded, err := decodeOptionU64(args[7]); err != nil || decoded != nil {
		t.Fatalf("refund after = %v, %v", decoded, err)
	}
	if decoded, err := decodeBool(args[8]); err != nil || decoded {
		t.Fatalf("notify payee = %v, want false", decoded)
	}
	if decoded, err := decodeOptionAddress(args[9]); err != nil || decoded != nil {
		t.Fatalf("refund to = %v, %v", decoded, err)
	}
}

func TestCreateEscrowArgShape(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()

	single, err := createEscrowArgs(payer, payee, testContractID, big.NewInt(1), "", []string{releaser}, 1, nil, nil, false, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(single) != 11 {
		t.Fatalf("create_escrow args = %d, want 11", len(single))
	}
	if single[9].Type != xdr.ScValTypeScvVoid || single[10].Type != xdr.ScValTypeScvVoid {
		t.Fatalf("create_escrow fee args have types %s/%s, want void/void (no fee)", single[9].Type, single[10].Type)
	}
	if single[5].Type != xdr.ScValTypeScvAddress {
		t.Fatalf("create_escrow releaser arg type = %s, want address", single[5].Type)
	}

	multi, err := createEscrowArgs(payer, payee, testContractID, big.NewInt(1), "", []string{releaser}, 1, nil, nil, false, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(multi) != 10 {
		t.Fatalf("create_escrow_with_releasers args = %d, want 10", len(multi))
	}
	if multi[5].Type != xdr.ScValTypeScvVec || multi[6].Type != xdr.ScValTypeScvU32 {
		t.Fatalf("with-releasers args have types %s/%s, want vec/u32", multi[5].Type, multi[6].Type)
	}
}

func TestCreateEscrowWithAcceptanceArgs(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	refundTo := keypair.MustRandom().Address()
	deadline := uint64(1_900_000_000)
	amount := big.NewInt(42)

	args, err := createEscrowWithAcceptanceArgs(payer, payee, testContractID, amount, "accept-ref", releaser, &deadline, true, &refundTo)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 9 {
		t.Fatalf("arg count = %d, want 9", len(args))
	}
	if got, err := decodeAddress(args[0]); err != nil || got != payer {
		t.Fatalf("payer = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[1]); err != nil || got != payee {
		t.Fatalf("payee = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[2]); err != nil || got != testContractID {
		t.Fatalf("token = %q, %v", got, err)
	}
	if got, err := decodeI128(args[3]); err != nil || got.Cmp(amount) != 0 {
		t.Fatalf("amount = %v, %v", got, err)
	}
	if got, err := decodeString(args[4]); err != nil || got != "accept-ref" {
		t.Fatalf("condition ref = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[5]); err != nil || got != releaser {
		t.Fatalf("releaser = %q, %v", got, err)
	}
	if got, err := decodeOptionU64(args[6]); err != nil || got == nil || *got != deadline {
		t.Fatalf("refund after = %v, %v", got, err)
	}
	if got, err := decodeBool(args[7]); err != nil || !got {
		t.Fatalf("requires acceptance = %v, %v", got, err)
	}
	if got, err := decodeOptionAddress(args[8]); err != nil || got == nil || *got != refundTo {
		t.Fatalf("refund to = %v, %v", got, err)
	}
}

func TestAcceptCancelAndTransferPayeeArgs(t *testing.T) {
	payee := keypair.MustRandom().Address()
	newPayee := keypair.MustRandom().Address()

	accept, err := acceptArgs(77, payee)
	if err != nil {
		t.Fatal(err)
	}
	if len(accept) != 2 {
		t.Fatalf("accept arg count = %d, want 2", len(accept))
	}
	if got, err := decodeU64(accept[0]); err != nil || got != 77 {
		t.Fatalf("accept escrow id = %d, %v", got, err)
	}
	if got, err := decodeAddress(accept[1]); err != nil || got != payee {
		t.Fatalf("accept payee = %q, %v", got, err)
	}

	cancel, err := cancelArgs(77, payee)
	if err != nil {
		t.Fatal(err)
	}
	if len(cancel) != 2 {
		t.Fatalf("cancel arg count = %d, want 2", len(cancel))
	}
	if got, err := decodeAddress(cancel[1]); err != nil || got != payee {
		t.Fatalf("cancel payer = %q, %v", got, err)
	}

	transfer, err := transferPayeeArgs(77, payee, newPayee)
	if err != nil {
		t.Fatal(err)
	}
	if len(transfer) != 3 {
		t.Fatalf("transfer_payee arg count = %d, want 3", len(transfer))
	}
	if got, err := decodeAddress(transfer[1]); err != nil || got != payee {
		t.Fatalf("current payee = %q, %v", got, err)
	}
	if got, err := decodeAddress(transfer[2]); err != nil || got != newPayee {
		t.Fatalf("new payee = %q, %v", got, err)
	}

	if _, err := transferPayeeArgs(77, payee, "not-an-address"); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("invalid new payee error = %v", err)
	}
}

func TestCreatePooledEscrowArgs(t *testing.T) {
	creator := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	target := new(big.Int).Lsh(big.NewInt(1), 100)

	args, err := createPooledEscrowArgs(creator, payee, testContractID, target, "pool-1", releaser, 1_900_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 7 {
		t.Fatalf("arg count = %d, want 7", len(args))
	}
	if got, err := decodeAddress(args[0]); err != nil || got != creator {
		t.Fatalf("creator = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[1]); err != nil || got != payee {
		t.Fatalf("payee = %q, %v", got, err)
	}
	if got, err := decodeI128(args[3]); err != nil || got.Cmp(target) != 0 {
		t.Fatalf("funding target = %v, %v", got, err)
	}
	if got, err := decodeString(args[4]); err != nil || got != "pool-1" {
		t.Fatalf("condition ref = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[5]); err != nil || got != releaser {
		t.Fatalf("releaser = %q, %v", got, err)
	}
	if got, err := decodeU64(args[6]); err != nil || got != 1_900_000_000 {
		t.Fatalf("funding deadline = %d, %v", got, err)
	}

	validation := []struct {
		name     string
		target   *big.Int
		deadline uint64
	}{
		{name: "nil target", target: nil, deadline: 1_900_000_000},
		{name: "zero target", target: big.NewInt(0), deadline: 1_900_000_000},
		{name: "over i128", target: new(big.Int).Add(maxI128, big.NewInt(1)), deadline: 1_900_000_000},
		{name: "no deadline", target: big.NewInt(1), deadline: 0},
	}
	for _, test := range validation {
		t.Run(test.name, func(t *testing.T) {
			if _, err := createPooledEscrowArgs(creator, payee, testContractID, test.target, "pool-1", releaser, test.deadline); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
}

func TestCreatePooledReleaseDeadlineArgs(t *testing.T) {
	creator := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	target := big.NewInt(50_000_000)
	releaseDeadline := uint64(1_900_003_600)

	args, err := createPooledReleaseDeadlineArgs(creator, payee, testContractID, target, "pool-rd", releaser, 1_900_000_000, &releaseDeadline)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 8 {
		t.Fatalf("arg count = %d, want 8", len(args))
	}
	if got, err := decodeU64(args[6]); err != nil || got != 1_900_000_000 {
		t.Fatalf("funding deadline = %d, %v", got, err)
	}
	if got, err := decodeOptionU64(args[7]); err != nil || got == nil || *got != releaseDeadline {
		t.Fatalf("release deadline = %v, %v, want %d", got, err, releaseDeadline)
	}

	noneArgs, err := createPooledReleaseDeadlineArgs(creator, payee, testContractID, target, "pool-rd-none", releaser, 1_900_000_000, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(noneArgs) != 8 {
		t.Fatalf("none arg count = %d, want 8", len(noneArgs))
	}
	if got, err := decodeOptionU64(noneArgs[7]); err != nil || got != nil {
		t.Fatalf("nil release deadline = %v, %v, want nil", got, err)
	}
}

func TestCreatePooledQuorumEscrowArgs(t *testing.T) {
	creator := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	r1 := keypair.MustRandom().Address()
	r2 := keypair.MustRandom().Address()
	r3 := keypair.MustRandom().Address()
	target := big.NewInt(75_000_000)

	args, err := createPooledQuorumEscrowArgs(creator, payee, testContractID, target, "pool-quorum", []string{r1, r2, r3}, 2, 1_900_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 8 {
		t.Fatalf("arg count = %d, want 8", len(args))
	}
	if got, err := decodeAddress(args[0]); err != nil || got != creator {
		t.Fatalf("creator = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[1]); err != nil || got != payee {
		t.Fatalf("payee = %q, %v", got, err)
	}
	if got, err := decodeI128(args[3]); err != nil || got.Cmp(target) != 0 {
		t.Fatalf("funding target = %v, %v", got, err)
	}
	if got, err := decodeString(args[4]); err != nil || got != "pool-quorum" {
		t.Fatalf("condition ref = %q, %v", got, err)
	}
	releaserVals, err := decodeVec(args[5])
	if err != nil || len(releaserVals) != 3 {
		t.Fatalf("releasers = %v, %v", releaserVals, err)
	}
	for i, want := range []string{r1, r2, r3} {
		if got, err := decodeAddress(releaserVals[i]); err != nil || got != want {
			t.Fatalf("releaser[%d] = %q, %v, want %q", i, got, err, want)
		}
	}
	if got, err := decodeU32(args[6]); err != nil || got != 2 {
		t.Fatalf("threshold = %d, %v, want 2", got, err)
	}
	if got, err := decodeU64(args[7]); err != nil || got != 1_900_000_000 {
		t.Fatalf("funding deadline = %d, %v", got, err)
	}

	validation := []struct {
		name      string
		releasers []string
		threshold uint32
		deadline  uint64
	}{
		{name: "empty releasers", releasers: nil, threshold: 1, deadline: 1_900_000_000},
		{name: "zero threshold", releasers: []string{r1}, threshold: 0, deadline: 1_900_000_000},
		{name: "threshold above len", releasers: []string{r1, r2}, threshold: 3, deadline: 1_900_000_000},
		{name: "duplicate releaser", releasers: []string{r1, r1}, threshold: 1, deadline: 1_900_000_000},
		{name: "no deadline", releasers: []string{r1}, threshold: 1, deadline: 0},
	}
	for _, test := range validation {
		t.Run(test.name, func(t *testing.T) {
			if _, err := createPooledQuorumEscrowArgs(creator, payee, testContractID, target, "pool-quorum", test.releasers, test.threshold, test.deadline); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
}

func TestCloseFailedRoundArgs(t *testing.T) {
	args := closeFailedRoundArgs(42)
	if len(args) != 1 {
		t.Fatalf("arg count = %d, want 1", len(args))
	}
	if got, err := decodeU64(args[0]); err != nil || got != 42 {
		t.Fatalf("escrow id = %d, %v, want 42", got, err)
	}
}

func TestContributeAndClaimRefundArgs(t *testing.T) {
	contributor := keypair.MustRandom().Address()

	contribute, err := contributeArgs(5, contributor, big.NewInt(1_000))
	if err != nil {
		t.Fatal(err)
	}
	if len(contribute) != 3 {
		t.Fatalf("contribute arg count = %d, want 3", len(contribute))
	}
	if got, err := decodeU64(contribute[0]); err != nil || got != 5 {
		t.Fatalf("escrow id = %d, %v", got, err)
	}
	if got, err := decodeAddress(contribute[1]); err != nil || got != contributor {
		t.Fatalf("payer = %q, %v", got, err)
	}
	if got, err := decodeI128(contribute[2]); err != nil || got.Cmp(big.NewInt(1_000)) != 0 {
		t.Fatalf("amount = %v, %v", got, err)
	}
	for _, amount := range []*big.Int{nil, big.NewInt(0), big.NewInt(-1)} {
		if _, err := contributeArgs(5, contributor, amount); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("amount %v error = %v, want ErrInvalidArgument", amount, err)
		}
	}

	claim, err := claimRefundArgs(5, contributor)
	if err != nil {
		t.Fatal(err)
	}
	if len(claim) != 2 {
		t.Fatalf("claim_refund arg count = %d, want 2", len(claim))
	}
	if got, err := decodeAddress(claim[1]); err != nil || got != contributor {
		t.Fatalf("contributor = %q, %v", got, err)
	}
}

func TestCreateEscrowsArgs(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payees := []string{keypair.MustRandom().Address(), keypair.MustRandom().Address()}
	releaser := keypair.MustRandom().Address()
	deadline := uint64(1_900_000_000)

	args, err := createEscrowsArgs(payer, []CreateItem{
		{Payee: payees[0], Token: testContractID, Amount: big.NewInt(10), ConditionRef: "batch-1", Releaser: releaser},
		{Payee: payees[1], Token: testContractID, Amount: big.NewInt(20), ConditionRef: "batch-2", Releaser: releaser, RefundAfter: &deadline},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 2 {
		t.Fatalf("arg count = %d, want 2", len(args))
	}
	if got, err := decodeAddress(args[0]); err != nil || got != payer {
		t.Fatalf("payer = %q, %v", got, err)
	}
	items, err := decodeVec(args[1])
	if err != nil || len(items) != 2 {
		t.Fatalf("items = %d, %v", len(items), err)
	}
	for i, want := range []struct {
		payee  string
		amount int64
		ref    string
		refund *uint64
	}{
		{payee: payees[0], amount: 10, ref: "batch-1"},
		{payee: payees[1], amount: 20, ref: "batch-2", refund: &deadline},
	} {
		fields, err := decodeMap(items[i])
		if err != nil {
			t.Fatalf("item %d: %v", i, err)
		}
		if got, err := decodeAddress(fields["payee"]); err != nil || got != want.payee {
			t.Fatalf("item %d payee = %q, %v", i, got, err)
		}
		if got, err := decodeI128(fields["amount"]); err != nil || got.Cmp(big.NewInt(want.amount)) != 0 {
			t.Fatalf("item %d amount = %v, %v", i, got, err)
		}
		if got, err := decodeString(fields["condition_ref"]); err != nil || got != want.ref {
			t.Fatalf("item %d condition ref = %q, %v", i, got, err)
		}
		if got, err := decodeAddress(fields["releaser"]); err != nil || got != releaser {
			t.Fatalf("item %d releaser = %q, %v", i, got, err)
		}
		if got, err := decodeOptionU64(fields["refund_after"]); err != nil {
			t.Fatalf("item %d refund after: %v", i, err)
		} else if want.refund == nil && got != nil {
			t.Fatalf("item %d refund after = %v, want none", i, got)
		} else if want.refund != nil && (got == nil || *got != *want.refund) {
			t.Fatalf("item %d refund after = %v, want %d", i, got, *want.refund)
		}
	}

	// Soroban rejects an ScMap whose keys are not sorted, so the encoded
	// items must come out in ascending symbol order (not struct field order).
	for i := range items {
		entries := **items[i].Map
		for j := 1; j < len(entries); j++ {
			prev, cur := string(*entries[j-1].Key.Sym), string(*entries[j].Key.Sym)
			if prev >= cur {
				t.Fatalf("item %d map keys not sorted: %q before %q", i, prev, cur)
			}
		}
	}

	// Every item is validated before encoding, so a bad item is rejected
	// instead of being sent.
	if _, err := createEscrowsArgs(payer, []CreateItem{{Payee: "GNOTANADDRESS", Token: testContractID, Amount: big.NewInt(1), Releaser: releaser}}); err == nil {
		t.Fatal("createEscrowsArgs accepted an invalid payee")
	}
	if _, err := createEscrowsArgs(payer, []CreateItem{{Payee: payees[0], Token: testContractID, Amount: big.NewInt(0), Releaser: releaser}}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("zero amount error = %v", err)
	}

	if MaxBatchSize != 16 || MaxSettleOps != 12 {
		t.Fatalf("limits = %d/%d, want 16/12 (contracts/escrow/src/constants.rs)", MaxBatchSize, MaxSettleOps)
	}
}

func TestSettleManyArgs(t *testing.T) {
	caller := keypair.MustRandom().Address()
	args, err := settleManyArgs(caller, []SettleOp{
		{EscrowID: 9, Action: SettleRelease},
		{EscrowID: 10, Action: SettleRefund},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 2 {
		t.Fatalf("arg count = %d, want 2", len(args))
	}
	if got, err := decodeAddress(args[0]); err != nil || got != caller {
		t.Fatalf("caller = %q, %v", got, err)
	}
	ops, err := decodeVec(args[1])
	if err != nil || len(ops) != 2 {
		t.Fatalf("ops = %d, %v", len(ops), err)
	}
	for i, want := range []struct {
		escrowID uint64
		action   string
	}{
		{escrowID: 9, action: "Release"},
		{escrowID: 10, action: "Refund"},
	} {
		tuple, err := decodeVec(ops[i])
		if err != nil || len(tuple) != 2 {
			t.Fatalf("op %d tuple = %d elements, %v", i, len(tuple), err)
		}
		if got, err := decodeU64(tuple[0]); err != nil || got != want.escrowID {
			t.Fatalf("op %d escrow id = %d, %v", i, got, err)
		}
		if got := decodeEnumName(t, tuple[1]); got != want.action {
			t.Fatalf("op %d action = %q, want %q", i, got, want.action)
		}
	}

	if _, err := settleManyArgs(caller, []SettleOp{{EscrowID: 1, Action: SettleAction(7)}}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("unknown action error = %v", err)
	}
}

// decodeEnumName returns the single symbol of a Soroban unit enum variant.
func decodeEnumName(t *testing.T, v xdr.ScVal) string {
	t.Helper()
	if v.Type != xdr.ScValTypeScvVec || v.Vec == nil || *v.Vec == nil {
		t.Fatalf("enum ScVal has type %s", v.Type)
	}
	variants := **v.Vec
	if len(variants) != 1 || variants[0].Type != xdr.ScValTypeScvSymbol || variants[0].Sym == nil {
		t.Fatal("enum ScVal is not a one-element symbol vec")
	}
	return string(*variants[0].Sym)
}

func TestCreateEscrowArgsValidation(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	tooLong := string(make([]byte, maxConditionRefLength+1))
	maxPlusOne := new(big.Int).Add(maxI128, big.NewInt(1))

	tests := []struct {
		name      string
		payee     string
		token     string
		amount    *big.Int
		condition string
		releasers []string
		threshold uint32
	}{
		{name: "no payee", payee: "", token: testContractID, amount: big.NewInt(1), releasers: []string{releaser}, threshold: 1},
		{name: "no token", payee: payee, token: "", amount: big.NewInt(1), releasers: []string{releaser}, threshold: 1},
		{name: "nil amount", payee: payee, token: testContractID, amount: nil, releasers: []string{releaser}, threshold: 1},
		{name: "zero amount", payee: payee, token: testContractID, amount: big.NewInt(0), releasers: []string{releaser}, threshold: 1},
		{name: "negative amount", payee: payee, token: testContractID, amount: big.NewInt(-1), releasers: []string{releaser}, threshold: 1},
		{name: "over i128", payee: payee, token: testContractID, amount: maxPlusOne, releasers: []string{releaser}, threshold: 1},
		{name: "condition too long", payee: payee, token: testContractID, amount: big.NewInt(1), condition: tooLong, releasers: []string{releaser}, threshold: 1},
		{name: "no releasers", payee: payee, token: testContractID, amount: big.NewInt(1), releasers: nil, threshold: 1},
		{name: "too many releasers", payee: payee, token: testContractID, amount: big.NewInt(1), releasers: make([]string, maxReleasers+1), threshold: 1},
		{name: "zero threshold", payee: payee, token: testContractID, amount: big.NewInt(1), releasers: []string{releaser}, threshold: 0},
		{name: "threshold above count", payee: payee, token: testContractID, amount: big.NewInt(1), releasers: []string{releaser}, threshold: 2},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, err := createEscrowArgs(payer, test.payee, test.token, test.amount, test.condition, test.releasers, test.threshold, nil, nil, false, false)
			if !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
}

func TestCreateEscrowUniqueRefRouting(t *testing.T) {
	baseArgs := []xdr.ScVal{scvString("existing-argument")}
	tests := []struct {
		name       string
		uniqueRef  bool
		wantMethod string
		wantArgs   int
	}{
		{name: "default preserves create_escrow", wantMethod: "create_escrow", wantArgs: 1},
		{name: "opt-in uses uniqueness entry point", uniqueRef: true, wantMethod: "create_escrow_with_uniqueness", wantArgs: 2},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			method, args := selectCreateEscrowMethod(tt.uniqueRef, append([]xdr.ScVal(nil), baseArgs...))
			if method != tt.wantMethod {
				t.Fatalf("method = %q, want %q", method, tt.wantMethod)
			}
			if len(args) != tt.wantArgs {
				t.Fatalf("argument count = %d, want %d", len(args), tt.wantArgs)
			}
			if tt.uniqueRef {
				unique, err := decodeBool(args[len(args)-1])
				if err != nil || !unique {
					t.Fatalf("unique_ref = %t, %v; want true", unique, err)
				}
			}
		})
	}
}

func TestDuplicateConditionRefIsTyped(t *testing.T) {
	err := NewContractError(60)
	if !errors.Is(err, ErrDuplicateConditionRef) {
		t.Fatalf("errors.Is(%v, ErrDuplicateConditionRef) = false", err)
	}
	var contractErr *ContractError
	if !errors.As(err, &contractErr) || contractErr.Code != 60 || contractErr.Name != "DuplicateConditionRef" {
		t.Fatalf("contract error = %#v, want code 60 DuplicateConditionRef", contractErr)
	}
}

func TestVestingScheduleValidate(t *testing.T) {
	u := func(v uint64) *uint64 { return &v }
	valid := []VestingSchedule{
		{Start: 10, End: 20},
		{Start: 10, End: 20, Cliff: u(10)}, // cliff at start
		{Start: 10, End: 20, Cliff: u(15)},
		{Start: 10, End: 20, Cliff: u(20)}, // cliff at end
		{Start: 0, End: math.MaxUint64},
	}
	for _, s := range valid {
		if err := s.Validate(); err != nil {
			t.Errorf("%+v: unexpected error %v", s, err)
		}
	}
	invalid := []VestingSchedule{
		{Start: 20, End: 10},
		{Start: 10, End: 10},
		{Start: 10, End: 20, Cliff: u(9)},
		{Start: 10, End: 20, Cliff: u(21)},
	}
	for _, s := range invalid {
		err := s.Validate()
		if !errors.Is(err, ErrInvalidVestingSchedule) || !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("%+v: error = %v, want ErrInvalidVestingSchedule and ErrInvalidArgument", s, err)
		}
	}
}

func TestCreateStreamedEscrowArgs(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	amount, _ := new(big.Int).SetString("90000000000000000000000", 10) // > int64
	deadline := uint64(3_000)
	cliff := uint64(1_500)

	args, err := createStreamedEscrowArgs(payer, CreateStreamedEscrowParams{
		Payee: payee, Token: testContractID, Amount: amount, ConditionRef: "stream-1",
		Releaser: releaser, RefundAfter: &deadline,
		Schedule: VestingSchedule{Start: 1_000, End: 2_000, Cliff: &cliff},
	})
	if err != nil {
		t.Fatal(err)
	}
	// create_streamed_escrow(payer, payee, token, amount, condition_ref,
	// releaser, refund_after, schedule) in contract-spec.json.
	if len(args) != 8 {
		t.Fatalf("arg count = %d, want 8", len(args))
	}
	for i, want := range []string{payer, payee, testContractID} {
		if got, err := decodeAddress(args[i]); err != nil || got != want {
			t.Fatalf("arg %d = %q, %v, want %q", i, got, err, want)
		}
	}
	if got, err := decodeI128(args[3]); err != nil || got.Cmp(amount) != 0 {
		t.Fatalf("amount = %v, %v", got, err)
	}
	if got, err := decodeString(args[4]); err != nil || got != "stream-1" {
		t.Fatalf("condition ref = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[5]); err != nil || got != releaser {
		t.Fatalf("releaser = %q, %v", got, err)
	}
	if got, err := decodeOptionU64(args[6]); err != nil || got == nil || *got != deadline {
		t.Fatalf("refund after = %v, %v", got, err)
	}
	schedule, err := decodeVestingSchedule(args[7])
	if err != nil || schedule.Start != 1_000 || schedule.End != 2_000 || schedule.Cliff == nil || *schedule.Cliff != cliff {
		t.Fatalf("schedule = %+v, %v", schedule, err)
	}

	// Optional fields absent encode as void.
	args, err = createStreamedEscrowArgs(payer, CreateStreamedEscrowParams{
		Payee: payee, Token: testContractID, Amount: big.NewInt(1), Releaser: releaser,
		Schedule: VestingSchedule{Start: 1, End: 2},
	})
	if err != nil {
		t.Fatal(err)
	}
	if args[6].Type != xdr.ScValTypeScvVoid {
		t.Fatalf("refund_after = %v, want void", args[6].Type)
	}
}

func TestCreateStreamedEscrowArgsValidation(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	base := func() CreateStreamedEscrowParams {
		return CreateStreamedEscrowParams{
			Payee: payee, Token: testContractID, Amount: big.NewInt(100), Releaser: releaser,
			Schedule: VestingSchedule{Start: 1, End: 2},
		}
	}
	tests := map[string]func(*CreateStreamedEscrowParams){
		"no payee":          func(p *CreateStreamedEscrowParams) { p.Payee = "" },
		"no token":          func(p *CreateStreamedEscrowParams) { p.Token = "" },
		"no releaser":       func(p *CreateStreamedEscrowParams) { p.Releaser = "" },
		"nil amount":        func(p *CreateStreamedEscrowParams) { p.Amount = nil },
		"zero amount":       func(p *CreateStreamedEscrowParams) { p.Amount = big.NewInt(0) },
		"negative amount":   func(p *CreateStreamedEscrowParams) { p.Amount = big.NewInt(-1) },
		"over i128":         func(p *CreateStreamedEscrowParams) { p.Amount = new(big.Int).Add(maxI128, big.NewInt(1)) },
		"condition too big": func(p *CreateStreamedEscrowParams) { p.ConditionRef = string(make([]byte, maxConditionRefLength+1)) },
		"start after end":   func(p *CreateStreamedEscrowParams) { p.Schedule = VestingSchedule{Start: 5, End: 2} },
		"cliff after end": func(p *CreateStreamedEscrowParams) {
			c := uint64(3)
			p.Schedule = VestingSchedule{Start: 1, End: 2, Cliff: &c}
		},
	}
	for name, mutate := range tests {
		t.Run(name, func(t *testing.T) {
			params := base()
			mutate(&params)
			if _, err := createStreamedEscrowArgs(payer, params); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
	// A schedule error is also the contract's InvalidVestingSchedule.
	params := base()
	params.Schedule = VestingSchedule{Start: 5, End: 2}
	if _, err := createStreamedEscrowArgs(payer, params); !errors.Is(err, ErrInvalidVestingSchedule) {
		t.Fatalf("error = %v, want ErrInvalidVestingSchedule", err)
	}
}

func TestStreamedMethodsRequireSignerAndRejectBadSchedule(t *testing.T) {
	client, err := New(Config{ContractID: testContractID})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := client.CreateStreamedEscrow(ctx, CreateStreamedEscrowParams{}); !errors.Is(err, ErrSignerRequired) {
		t.Fatalf("CreateStreamedEscrow error = %v, want ErrSignerRequired", err)
	}
	if _, err := client.Withdraw(ctx, 1, nil); !errors.Is(err, ErrSignerRequired) {
		t.Fatalf("Withdraw error = %v, want ErrSignerRequired", err)
	}
	if _, err := client.GetVesting(ctx, 1); !errors.Is(err, ErrSignerRequired) {
		t.Fatalf("GetVesting error = %v, want ErrSignerRequired", err)
	}

	f := newFakeRPC()
	signed := newTestClient(t, f)
	_, err = signed.CreateStreamedEscrow(ctx, CreateStreamedEscrowParams{
		Payee: keypair.MustRandom().Address(), Token: testContractID, Amount: big.NewInt(1),
		Releaser: keypair.MustRandom().Address(), Schedule: VestingSchedule{Start: 9, End: 3},
	})
	if !errors.Is(err, ErrInvalidVestingSchedule) {
		t.Fatalf("error = %v, want ErrInvalidVestingSchedule", err)
	}
	if len(f.simulatedCalls) != 0 {
		t.Fatalf("a bad schedule reached the network: %v", f.simulatedCalls)
	}
	_, err = signed.CreateStreamedEscrow(ctx, CreateStreamedEscrowParams{Payer: keypair.MustRandom().Address()})
	if !errors.Is(err, ErrUnsupportedAuthorization) {
		t.Fatalf("mismatched payer error = %v, want ErrUnsupportedAuthorization", err)
	}
}

func TestGetVestingDecodesSimulation(t *testing.T) {
	cliff := uint64(15)
	want := VestingInfo{
		Schedule:    VestingSchedule{Start: 10, End: 20, Cliff: &cliff},
		TotalAmount: big.NewInt(1_000), VestedAmount: big.NewInt(500),
		WithdrawnAmount: big.NewInt(200), ClaimableAmount: big.NewInt(300),
	}
	value, err := vestingInfoScVal(want)
	if err != nil {
		t.Fatal(err)
	}
	f := newFakeRPC()
	simulateReturning(t, f, value)
	client := newTestClient(t, f)

	got, err := client.GetVesting(context.Background(), 42)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.simulatedCalls) != 1 || f.simulatedCalls[0] != "get_vesting" {
		t.Fatalf("simulated = %v, want [get_vesting]", f.simulatedCalls)
	}
	if got.ClaimableAmount.Cmp(big.NewInt(300)) != 0 || got.TotalAmount.Cmp(big.NewInt(1_000)) != 0 ||
		got.Schedule.Cliff == nil || *got.Schedule.Cliff != 15 {
		t.Fatalf("got %+v", got)
	}
}

func TestCreateScheduleArgs(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	amount, _ := new(big.Int).SetString("90000000000000000000000", 10) // > int64
	refundAfterSeconds := uint64(86_400)

	args, err := createScheduleArgs(payer, CreateScheduleParams{
		Payee:              payee,
		Token:              testContractID,
		Amount:             amount,
		ConditionRef:       "sched-1",
		Releaser:           releaser,
		RefundAfterSeconds: &refundAfterSeconds,
		PeriodSeconds:      2_592_000,
		TotalPeriods:       12,
		FirstDue:           1_900_000_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	// create_schedule(payer, payee, token, amount, condition_ref, releaser,
	// refund_after_seconds, period_seconds, total_periods, first_due)
	if len(args) != 10 {
		t.Fatalf("arg count = %d, want 10", len(args))
	}
	for i, want := range []string{payer, payee, testContractID} {
		if got, err := decodeAddress(args[i]); err != nil || got != want {
			t.Fatalf("arg %d = %q, %v, want %q", i, got, err, want)
		}
	}
	if got, err := decodeI128(args[3]); err != nil || got.Cmp(amount) != 0 {
		t.Fatalf("amount = %v, %v", got, err)
	}
	if got, err := decodeString(args[4]); err != nil || got != "sched-1" {
		t.Fatalf("condition_ref = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[5]); err != nil || got != releaser {
		t.Fatalf("releaser = %q, %v", got, err)
	}
	if got, err := decodeOptionU64(args[6]); err != nil || got == nil || *got != refundAfterSeconds {
		t.Fatalf("refund_after_seconds = %v, %v", got, err)
	}
	if got, err := decodeU64(args[7]); err != nil || got != 2_592_000 {
		t.Fatalf("period_seconds = %d, %v", got, err)
	}
	if got, err := decodeU32(args[8]); err != nil || got != 12 {
		t.Fatalf("total_periods = %d, %v", got, err)
	}
	if got, err := decodeU64(args[9]); err != nil || got != 1_900_000_000 {
		t.Fatalf("first_due = %d, %v", got, err)
	}

	// Optional refund_after_seconds absent encodes as void.
	args, err = createScheduleArgs(payer, CreateScheduleParams{
		Payee:         payee,
		Token:         testContractID,
		Amount:        big.NewInt(1),
		Releaser:      releaser,
		PeriodSeconds: 60,
		TotalPeriods:  1,
		FirstDue:      0,
	})
	if err != nil {
		t.Fatal(err)
	}
	if args[6].Type != xdr.ScValTypeScvVoid {
		t.Fatalf("refund_after_seconds = %v, want void", args[6].Type)
	}
}

func setupFakeWrite(t *testing.T, f *fakeRPC, returnVal xdr.ScVal) {
	t.Helper()
	txData, err := xdr.MarshalBase64(xdr.SorobanTransactionData{})
	if err != nil {
		t.Fatal(err)
	}
	f.simulateResponse = protocol.SimulateTransactionResponse{
		LatestLedger:       f.latestLedger,
		TransactionDataXDR: txData,
		Results:            []protocol.SimulateHostFunctionResult{{}},
	}
	meta := xdr.TransactionMeta{
		V: 3,
		V3: &xdr.TransactionMetaV3{
			SorobanMeta: &xdr.SorobanTransactionMeta{
				ReturnValue: returnVal,
			},
		},
	}
	metaXDR, err := xdr.MarshalBase64(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.finalResponse = protocol.GetTransactionResponse{
		TransactionDetails: protocol.TransactionDetails{
			Status:        protocol.TransactionStatusSuccess,
			Ledger:        101,
			ResultMetaXDR: metaXDR,
		},
	}
}

func decodeSentInvoke(t *testing.T, envelopeXDR string) (xdr.TransactionEnvelope, xdr.InvokeContractArgs) {
	t.Helper()
	var env xdr.TransactionEnvelope
	if err := xdr.SafeUnmarshalBase64(envelopeXDR, &env); err != nil {
		t.Fatalf("unmarshal sent envelope: %v", err)
	}
	if env.V1 == nil || len(env.V1.Tx.Operations) != 1 {
		t.Fatalf("expected 1 operation in V1 envelope")
	}
	op := env.V1.Tx.Operations[0].Body.InvokeHostFunctionOp
	if op == nil || op.HostFunction.InvokeContract == nil {
		t.Fatalf("operation is not InvokeContract")
	}
	return env, *op.HostFunction.InvokeContract
}

func TestCreateScheduleArgsValidation(t *testing.T) {
	payer := keypair.MustRandom().Address()
	payee := keypair.MustRandom().Address()
	releaser := keypair.MustRandom().Address()
	base := func() CreateScheduleParams {
		return CreateScheduleParams{
			Payee:         payee,
			Token:         testContractID,
			Amount:        big.NewInt(100),
			ConditionRef:  "sched-1",
			Releaser:      releaser,
			PeriodSeconds: 3600,
			TotalPeriods:  3,
			FirstDue:      1_900_000_000,
		}
	}
	tests := map[string]func(*CreateScheduleParams){
		"no payee":          func(p *CreateScheduleParams) { p.Payee = "" },
		"no token":          func(p *CreateScheduleParams) { p.Token = "" },
		"no releaser":       func(p *CreateScheduleParams) { p.Releaser = "" },
		"nil amount":        func(p *CreateScheduleParams) { p.Amount = nil },
		"zero amount":       func(p *CreateScheduleParams) { p.Amount = big.NewInt(0) },
		"negative amount":   func(p *CreateScheduleParams) { p.Amount = big.NewInt(-1) },
		"over i128":         func(p *CreateScheduleParams) { p.Amount = new(big.Int).Add(maxI128, big.NewInt(1)) },
		"zero period":       func(p *CreateScheduleParams) { p.PeriodSeconds = 0 },
		"zero total":        func(p *CreateScheduleParams) { p.TotalPeriods = 0 },
		"condition too big": func(p *CreateScheduleParams) { p.ConditionRef = string(make([]byte, maxConditionRefLength+1)) },
	}
	for name, mutate := range tests {
		t.Run(name, func(t *testing.T) {
			params := base()
			mutate(&params)
			if _, err := createScheduleArgs(payer, params); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
	// Zero period/total also wrap ErrInvalidSchedule.
	p := base()
	p.PeriodSeconds = 0
	if _, err := createScheduleArgs(payer, p); !errors.Is(err, ErrInvalidSchedule) {
		t.Fatalf("zero period error = %v, want ErrInvalidSchedule", err)
	}
	p = base()
	p.TotalPeriods = 0
	if _, err := createScheduleArgs(payer, p); !errors.Is(err, ErrInvalidSchedule) {
		t.Fatalf("zero total error = %v, want ErrInvalidSchedule", err)
	}
}

func TestCreateScheduleFakeRPC(t *testing.T) {
	f := newFakeRPC()
	setupFakeWrite(t, f, scvU64(9))
	client := newTestClient(t, f)

	res, err := client.CreateSchedule(context.Background(), CreateScheduleParams{
		Payee:         keypair.MustRandom().Address(),
		Token:         testContractID,
		Amount:        big.NewInt(500),
		ConditionRef:  "monthly",
		Releaser:      keypair.MustRandom().Address(),
		PeriodSeconds: 86_400,
		TotalPeriods:  6,
		FirstDue:      1_900_000_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.ScheduleID != 9 || res.TxHash != "fakehash" {
		t.Fatalf("CreateSchedule result = %+v, want ScheduleID=9 TxHash=fakehash", res)
	}
	if len(f.simulatedCalls) != 1 || f.simulatedCalls[0] != "create_schedule" {
		t.Fatalf("simulatedCalls = %v, want [create_schedule]", f.simulatedCalls)
	}
	// Mismatched payer fails offline with ErrUnsupportedAuthorization.
	_, err = client.CreateSchedule(context.Background(), CreateScheduleParams{
		Payer:         keypair.MustRandom().Address(),
		Payee:         keypair.MustRandom().Address(),
		Token:         testContractID,
		Amount:        big.NewInt(500),
		Releaser:      keypair.MustRandom().Address(),
		PeriodSeconds: 86_400,
		TotalPeriods:  6,
	})
	if !errors.Is(err, ErrUnsupportedAuthorization) {
		t.Fatalf("mismatched payer error = %v, want ErrUnsupportedAuthorization", err)
	}
}

func TestFundNextEncodingAndFeePayerOnly(t *testing.T) {
	f := newFakeRPC()
	setupFakeWrite(t, f, scvU64(42))

	keeperKP := keypair.MustRandom()
	keeperSigner := NewKeypairSignerFromKeypair(keeperKP, network.TestNetworkPassphrase)
	client, err := New(Config{
		ContractID:   testContractID,
		PollInterval: 1,
		PollTimeout:  1_000_000_000,
		Signer:       keeperSigner,
	})
	if err != nil {
		t.Fatal(err)
	}
	client.rpc = f

	res, err := client.FundNext(context.Background(), 7)
	if err != nil {
		t.Fatal(err)
	}
	if res.EscrowID != 42 || res.TxHash != "fakehash" {
		t.Fatalf("FundNext result = %+v, want EscrowID=42 TxHash=fakehash", res)
	}
	if len(f.sentRequests) != 1 {
		t.Fatalf("sentRequests = %d, want 1", len(f.sentRequests))
	}

	env, invoke := decodeSentInvoke(t, f.sentRequests[0].Transaction)
	if string(invoke.FunctionName) != "fund_next" {
		t.Fatalf("function = %q, want fund_next", invoke.FunctionName)
	}
	if len(invoke.Args) != 1 {
		t.Fatalf("fund_next args = %d, want 1", len(invoke.Args))
	}
	if got, err := decodeU64(invoke.Args[0]); err != nil || got != 7 {
		t.Fatalf("schedule_id arg = %d, %v, want 7", got, err)
	}

	// Verify the transaction is signed by the keeper (fee payer) only, with no
	// Soroban auth entries required for the schedule's payer.
	if env.V1.Tx.SourceAccount.ToAccountId().Address() != keeperKP.Address() {
		t.Fatalf("source account = %s, want keeper %s", env.V1.Tx.SourceAccount.ToAccountId().Address(), keeperKP.Address())
	}
	if len(env.V1.Signatures) != 1 {
		t.Fatalf("signatures = %d, want 1 (fee payer only)", len(env.V1.Signatures))
	}
	hash, err := network.HashTransactionInEnvelope(env, network.TestNetworkPassphrase)
	if err != nil {
		t.Fatal(err)
	}
	if err := keeperKP.Verify(hash[:], env.V1.Signatures[0].Signature); err != nil {
		t.Fatalf("keeper fee-payer signature verification failed: %v", err)
	}
	if auth := env.V1.Tx.Operations[0].Body.InvokeHostFunctionOp.Auth; len(auth) != 0 {
		t.Fatalf("fund_next auth entries = %d, want 0 (allowance authorizes pull)", len(auth))
	}
}

func TestCancelScheduleEncodingAndFakeRPC(t *testing.T) {
	f := newFakeRPC()
	setupFakeWrite(t, f, scvVoid())
	client := newTestClient(t, f)

	res, err := client.CancelSchedule(context.Background(), 13)
	if err != nil {
		t.Fatal(err)
	}
	if res.TxHash != "fakehash" {
		t.Fatalf("CancelSchedule TxHash = %q, want fakehash", res.TxHash)
	}
	if len(f.sentRequests) != 1 {
		t.Fatalf("sentRequests = %d, want 1", len(f.sentRequests))
	}
	_, invoke := decodeSentInvoke(t, f.sentRequests[0].Transaction)
	if string(invoke.FunctionName) != "cancel_schedule" {
		t.Fatalf("function = %q, want cancel_schedule", invoke.FunctionName)
	}
	if len(invoke.Args) != 2 {
		t.Fatalf("cancel_schedule args = %d, want 2", len(invoke.Args))
	}
	if got, err := decodeU64(invoke.Args[0]); err != nil || got != 13 {
		t.Fatalf("schedule_id = %d, %v, want 13", got, err)
	}
	if got, err := decodeAddress(invoke.Args[1]); err != nil || got != client.signer.Address() {
		t.Fatalf("payer = %q, %v, want %q", got, err, client.signer.Address())
	}
}

func TestGetScheduleDecodesAllFields(t *testing.T) {
	refundWindow := uint64(86_400)
	amount, _ := new(big.Int).SetString("123456789012345678901234", 10) // > int64
	cases := []struct {
		name string
		want RecurringSchedule
	}{
		{
			name: "with refund window active",
			want: RecurringSchedule{
				Payer:              keypair.MustRandom().Address(),
				Payee:              keypair.MustRandom().Address(),
				Token:              testContractID,
				Amount:             amount,
				ConditionRef:       "retainer-2026",
				Releaser:           keypair.MustRandom().Address(),
				RefundAfterSeconds: &refundWindow,
				PeriodSeconds:      2_592_000,
				TotalPeriods:       12,
				PeriodsFunded:      3,
				NextDue:            1_900_000_000,
				Cancelled:          false,
			},
		},
		{
			name: "no refund window cancelled",
			want: RecurringSchedule{
				Payer:              keypair.MustRandom().Address(),
				Payee:              keypair.MustRandom().Address(),
				Token:              testContractID,
				Amount:             big.NewInt(1_000),
				ConditionRef:       "",
				Releaser:           keypair.MustRandom().Address(),
				RefundAfterSeconds: nil,
				PeriodSeconds:      60,
				TotalPeriods:       2,
				PeriodsFunded:      1,
				NextDue:            1_900_000_060,
				Cancelled:          true,
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			val, err := recurringScheduleScVal(tc.want)
			if err != nil {
				t.Fatal(err)
			}
			f := newFakeRPC()
			simulateReturning(t, f, val)
			client := newTestClient(t, f)

			got, err := client.GetSchedule(context.Background(), 5)
			if err != nil {
				t.Fatal(err)
			}
			if got == nil {
				t.Fatal("GetSchedule returned nil")
			}
			if len(f.simulatedCalls) != 1 || f.simulatedCalls[0] != "get_schedule" {
				t.Fatalf("simulatedCalls = %v, want [get_schedule]", f.simulatedCalls)
			}
			if got.Payer != tc.want.Payer || got.Payee != tc.want.Payee || got.Token != tc.want.Token ||
				got.Amount.Cmp(tc.want.Amount) != 0 || got.ConditionRef != tc.want.ConditionRef ||
				got.Releaser != tc.want.Releaser || got.PeriodSeconds != tc.want.PeriodSeconds ||
				got.TotalPeriods != tc.want.TotalPeriods || got.PeriodsFunded != tc.want.PeriodsFunded ||
				got.NextDue != tc.want.NextDue || got.Cancelled != tc.want.Cancelled {
				t.Fatalf("got %+v, want %+v", *got, tc.want)
			}
			if (got.RefundAfterSeconds == nil) != (tc.want.RefundAfterSeconds == nil) ||
				(got.RefundAfterSeconds != nil && *got.RefundAfterSeconds != *tc.want.RefundAfterSeconds) {
				t.Fatalf("RefundAfterSeconds = %v, want %v", got.RefundAfterSeconds, tc.want.RefundAfterSeconds)
			}
		})
	}
}

func TestGetScheduleMissingReturnsNilAndNotFound(t *testing.T) {
	f := newFakeRPC()
	f.simulateResponse = protocol.SimulateTransactionResponse{
		Error: "HostError: Error(Contract, #1)",
	}
	client := newTestClient(t, f)

	got, err := client.GetSchedule(context.Background(), 999)
	if got != nil {
		t.Fatalf("GetSchedule on missing id = %+v, want nil", got)
	}
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetSchedule error = %v, want ErrNotFound", err)
	}
	var contractErr *ContractError
	if !errors.As(err, &contractErr) || contractErr.Code != 1 {
		t.Fatalf("errors.As = %#v, want code 1", contractErr)
	}
}

func TestApproveScheduleAllowanceEncodingAndValidation(t *testing.T) {
	// Generate a distinct valid C... token contract address.
	var rawToken [32]byte
	for i := range rawToken {
		rawToken[i] = byte(i + 1)
	}
	tokenID, err := strkey.Encode(strkey.VersionByteContract, rawToken[:])
	if err != nil {
		t.Fatal(err)
	}

	f := newFakeRPC()
	setupFakeWrite(t, f, scvVoid())
	client := newTestClient(t, f)

	// Invalid arguments must fail BEFORE any network call.
	invalid := []struct {
		name   string
		token  string
		amount *big.Int
		ledger uint32
	}{
		{"zero amount", tokenID, big.NewInt(0), 5000},
		{"negative amount", tokenID, big.NewInt(-10), 5000},
		{"nil amount", tokenID, nil, 5000},
		{"over i128", tokenID, new(big.Int).Add(maxI128, big.NewInt(1)), 5000},
		{"zero ledger", tokenID, big.NewInt(100), 0},
		{"empty token", "", big.NewInt(100), 5000},
		{"account address as token", keypair.MustRandom().Address(), big.NewInt(100), 5000},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := client.ApproveScheduleAllowance(context.Background(), tc.token, tc.amount, tc.ledger); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
	if len(f.simulatedCalls) != 0 || len(f.sentRequests) != 0 {
		t.Fatalf("invalid ApproveScheduleAllowance reached network: simulated=%v sent=%d", f.simulatedCalls, len(f.sentRequests))
	}

	// Valid call invokes the token contract's SEP-41 approve(from, spender, amount, live_until_ledger).
	amount := big.NewInt(120_000_000)
	res, err := client.ApproveScheduleAllowance(context.Background(), tokenID, amount, 250_000)
	if err != nil {
		t.Fatal(err)
	}
	if res.TxHash != "fakehash" {
		t.Fatalf("TxHash = %q, want fakehash", res.TxHash)
	}
	if len(f.sentRequests) != 1 {
		t.Fatalf("sentRequests = %d, want 1", len(f.sentRequests))
	}
	_, invoke := decodeSentInvoke(t, f.sentRequests[0].Transaction)
	targetContract, err := scAddressString(invoke.ContractAddress)
	if err != nil || targetContract != tokenID {
		t.Fatalf("target contract = %q (%v), want token %q", targetContract, err, tokenID)
	}
	if string(invoke.FunctionName) != "approve" {
		t.Fatalf("function = %q, want approve", invoke.FunctionName)
	}
	if len(invoke.Args) != 4 {
		t.Fatalf("approve args = %d, want 4", len(invoke.Args))
	}
	if from, err := decodeAddress(invoke.Args[0]); err != nil || from != client.signer.Address() {
		t.Fatalf("from = %q (%v), want payer %q", from, err, client.signer.Address())
	}
	if spender, err := decodeAddress(invoke.Args[1]); err != nil || spender != testContractID {
		t.Fatalf("spender = %q (%v), want escrow contract %q", spender, err, testContractID)
	}
	if gotAmount, err := decodeI128(invoke.Args[2]); err != nil || gotAmount.Cmp(amount) != 0 {
		t.Fatalf("amount = %v (%v), want %v", gotAmount, err, amount)
	}
	if ledger, err := decodeU32(invoke.Args[3]); err != nil || ledger != 250_000 {
		t.Fatalf("live_until_ledger = %d (%v), want 250000", ledger, err)
	}
}

func TestScheduleRespectsContextCancellation(t *testing.T) {
	f := newFakeRPC()
	client := newTestClient(t, f)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	if _, err := client.CreateSchedule(ctx, CreateScheduleParams{
		Payee:         keypair.MustRandom().Address(),
		Token:         testContractID,
		Amount:        big.NewInt(100),
		Releaser:      keypair.MustRandom().Address(),
		PeriodSeconds: 60,
		TotalPeriods:  2,
	}); !errors.Is(err, context.Canceled) {
		t.Fatalf("CreateSchedule with canceled ctx = %v, want context.Canceled", err)
	}
	if _, err := client.FundNext(ctx, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("FundNext with canceled ctx = %v, want context.Canceled", err)
	}
	if _, err := client.CancelSchedule(ctx, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("CancelSchedule with canceled ctx = %v, want context.Canceled", err)
	}
	if _, err := client.GetSchedule(ctx, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("GetSchedule with canceled ctx = %v, want context.Canceled", err)
	}
	if _, err := client.ApproveScheduleAllowance(ctx, testContractID, big.NewInt(100), 1000); !errors.Is(err, context.Canceled) {
		t.Fatalf("ApproveScheduleAllowance with canceled ctx = %v, want context.Canceled", err)
	}
}

// bulkFakeRPC is a thread-safe offline rpcClient for testing concurrent
// read-only simulations such as GetEscrows, NextEscrowID and GetAllowedTokens.
type bulkFakeRPC struct {
	mu           sync.Mutex
	chunks       [][]uint64
	methods      []string
	simulateFunc func(ctx context.Context, method string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error)
}

func (f *bulkFakeRPC) Close() error { return nil }

func (f *bulkFakeRPC) GetNetwork(context.Context) (protocol.GetNetworkResponse, error) {
	return protocol.GetNetworkResponse{Passphrase: network.TestNetworkPassphrase}, nil
}

func (f *bulkFakeRPC) GetLatestLedger(context.Context) (protocol.GetLatestLedgerResponse, error) {
	return protocol.GetLatestLedgerResponse{Sequence: 100}, nil
}

func (f *bulkFakeRPC) LoadAccount(ctx context.Context, address string) (txnbuild.Account, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return &txnbuild.SimpleAccount{AccountID: address, Sequence: 7}, nil
}

func (f *bulkFakeRPC) SimulateTransaction(ctx context.Context, request protocol.SimulateTransactionRequest) (protocol.SimulateTransactionResponse, error) {
	method, args, err := decodeInvokedCall(request.Transaction)
	if err != nil {
		return protocol.SimulateTransactionResponse{}, err
	}
	f.mu.Lock()
	f.methods = append(f.methods, method)
	if method == "get_escrows" && len(args) == 1 {
		if ids, decErr := decodeU64Vec(args[0]); decErr == nil {
			f.chunks = append(f.chunks, ids)
		}
	}
	f.mu.Unlock()
	if f.simulateFunc != nil {
		return f.simulateFunc(ctx, method, args)
	}
	return protocol.SimulateTransactionResponse{}, nil
}

func (f *bulkFakeRPC) SendTransaction(context.Context, protocol.SendTransactionRequest) (protocol.SendTransactionResponse, error) {
	return protocol.SendTransactionResponse{}, nil
}

func (f *bulkFakeRPC) PollTransactionWithOptions(context.Context, string, rpcclient.PollTransactionOptions) (protocol.GetTransactionResponse, error) {
	return protocol.GetTransactionResponse{}, nil
}

func (f *bulkFakeRPC) GetEvents(context.Context, protocol.GetEventsRequest) (protocol.GetEventsResponse, error) {
	return protocol.GetEventsResponse{}, nil
}

func decodeInvokedCall(envelopeXDR string) (string, []xdr.ScVal, error) {
	var envelope xdr.TransactionEnvelope
	if err := xdr.SafeUnmarshalBase64(envelopeXDR, &envelope); err != nil {
		return "", nil, err
	}
	if envelope.V1 == nil {
		return "", nil, errors.New("expected V1 transaction envelope")
	}
	for _, op := range envelope.V1.Tx.Operations {
		if op.Body.InvokeHostFunctionOp != nil && op.Body.InvokeHostFunctionOp.HostFunction.InvokeContract != nil {
			invoke := op.Body.InvokeHostFunctionOp.HostFunction.InvokeContract
			return string(invoke.FunctionName), []xdr.ScVal(invoke.Args), nil
		}
	}
	return "", nil, errors.New("no InvokeContract operation found")
}

func newBulkTestClient(t *testing.T, rpc rpcClient) *Client {
	t.Helper()
	client, err := New(Config{
		ContractID:   testContractID,
		PollInterval: time.Millisecond,
		PollTimeout:  time.Second,
		Signer:       NewKeypairSignerFromKeypair(keypair.MustRandom(), network.TestNetworkPassphrase),
	})
	if err != nil {
		t.Fatal(err)
	}
	client.rpc = rpc
	return client
}

func sampleEscrowForID(id uint64) Escrow {
	return Escrow{
		Payer:        keypair.MustRandom().Address(),
		Payee:        keypair.MustRandom().Address(),
		Token:        testContractID,
		Amount:       big.NewInt(int64(id+1) * 1_000_000),
		ConditionRef: fmt.Sprintf("escrow-%d", id),
		Releasers:    []string{keypair.MustRandom().Address()},
		Threshold:    1,
		Status:       EscrowStatusFunded,
	}
}

func simulateResponseWithScVal(t *testing.T, val xdr.ScVal) protocol.SimulateTransactionResponse {
	t.Helper()
	encoded := returnValueXDR(t, val)
	return protocol.SimulateTransactionResponse{
		LatestLedger: 100,
		Results:      []protocol.SimulateHostFunctionResult{{ReturnValueXDR: &encoded}},
	}
}

func TestGetEscrowsChunkingAt24And25(t *testing.T) {
	t.Run("24 ids makes one chunk", func(t *testing.T) {
		records := make(map[uint64]Escrow, MaxGetEscrows)
		ids := make([]uint64, MaxGetEscrows)
		for i := 0; i < MaxGetEscrows; i++ {
			id := uint64(100 + i)
			ids[i] = id
			records[id] = sampleEscrowForID(id)
		}

		f := &bulkFakeRPC{
			simulateFunc: func(_ context.Context, method string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
				if method != "get_escrows" {
					t.Fatalf("unexpected method %q", method)
				}
				chunkIDs, err := decodeU64Vec(args[0])
				if err != nil {
					return protocol.SimulateTransactionResponse{}, err
				}
				vals := make([]xdr.ScVal, len(chunkIDs))
				for i, id := range chunkIDs {
					val, err := escrowDataScVal(records[id])
					if err != nil {
						return protocol.SimulateTransactionResponse{}, err
					}
					vals[i] = val
				}
				return simulateResponseWithScVal(t, scvVec(vals)), nil
			},
		}
		client := newBulkTestClient(t, f)

		got, err := client.GetEscrows(context.Background(), ids)
		if err != nil {
			t.Fatal(err)
		}
		if len(f.chunks) != 1 {
			t.Fatalf("chunks = %d, want 1", len(f.chunks))
		}
		if !reflect.DeepEqual(f.chunks[0], ids) {
			t.Fatalf("chunk 0 = %v, want %v", f.chunks[0], ids)
		}
		if len(got) != MaxGetEscrows {
			t.Fatalf("len(got) = %d, want %d", len(got), MaxGetEscrows)
		}
		for _, id := range ids {
			if got[id] == nil || got[id].ConditionRef != records[id].ConditionRef {
				t.Fatalf("got[%d] = %+v, want %+v", id, got[id], records[id])
			}
		}
	})

	t.Run("25 ids makes two chunks of 24 and 1", func(t *testing.T) {
		total := MaxGetEscrows + 1
		records := make(map[uint64]Escrow, total)
		ids := make([]uint64, total)
		for i := 0; i < total; i++ {
			id := uint64(200 + i)
			ids[i] = id
			records[id] = sampleEscrowForID(id)
		}

		f := &bulkFakeRPC{
			simulateFunc: func(_ context.Context, method string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
				if method != "get_escrows" {
					t.Fatalf("unexpected method %q", method)
				}
				chunkIDs, err := decodeU64Vec(args[0])
				if err != nil {
					return protocol.SimulateTransactionResponse{}, err
				}
				vals := make([]xdr.ScVal, len(chunkIDs))
				for i, id := range chunkIDs {
					val, err := escrowDataScVal(records[id])
					if err != nil {
						return protocol.SimulateTransactionResponse{}, err
					}
					vals[i] = val
				}
				return simulateResponseWithScVal(t, scvVec(vals)), nil
			},
		}
		client := newBulkTestClient(t, f)

		got, err := client.GetEscrows(context.Background(), ids)
		if err != nil {
			t.Fatal(err)
		}
		if len(f.chunks) != 2 {
			t.Fatalf("chunks = %d, want 2", len(f.chunks))
		}
		// Chunks may execute concurrently in any order; sort by first element to assert exact contents.
		chunks := append([][]uint64(nil), f.chunks...)
		sort.Slice(chunks, func(i, j int) bool { return chunks[i][0] < chunks[j][0] })
		if !reflect.DeepEqual(chunks[0], ids[:MaxGetEscrows]) {
			t.Fatalf("chunk 0 = %v, want %v", chunks[0], ids[:MaxGetEscrows])
		}
		if !reflect.DeepEqual(chunks[1], ids[MaxGetEscrows:]) {
			t.Fatalf("chunk 1 = %v, want %v", chunks[1], ids[MaxGetEscrows:])
		}
		if len(got) != total {
			t.Fatalf("len(got) = %d, want %d", len(got), total)
		}
		for _, id := range ids {
			if got[id] == nil || got[id].ConditionRef != records[id].ConditionRef {
				t.Fatalf("got[%d] = %+v, want %+v", id, got[id], records[id])
			}
		}
	})
}

func TestGetEscrowsEmptyInputMakesNoCall(t *testing.T) {
	f := &bulkFakeRPC{}
	client := newBulkTestClient(t, f)

	for _, input := range [][]uint64{nil, {}} {
		got, err := client.GetEscrows(context.Background(), input)
		if err != nil {
			t.Fatalf("GetEscrows(%v) error = %v", input, err)
		}
		if got == nil || len(got) != 0 {
			t.Fatalf("GetEscrows(%v) = %#v, want non-nil empty map", input, got)
		}
	}
	if len(f.methods) != 0 {
		t.Fatalf("RPC methods called = %v, want none", f.methods)
	}
}

func TestGetEscrowsUnknownAndReclaimedReturnNilEntries(t *testing.T) {
	known := sampleEscrowForID(10)
	f := &bulkFakeRPC{
		simulateFunc: func(_ context.Context, _ string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
			chunkIDs, err := decodeU64Vec(args[0])
			if err != nil {
				return protocol.SimulateTransactionResponse{}, err
			}
			vals := make([]xdr.ScVal, len(chunkIDs))
			for i, id := range chunkIDs {
				if id == 10 {
					val, err := escrowDataScVal(known)
					if err != nil {
						return protocol.SimulateTransactionResponse{}, err
					}
					vals[i] = val
				} else {
					// Both unknown ids (999) and reclaimed settled ids (5) return None (ScvVoid).
					vals[i] = scvVoid()
				}
			}
			return simulateResponseWithScVal(t, scvVec(vals)), nil
		},
	}
	client := newBulkTestClient(t, f)

	ids := []uint64{5, 10, 999}
	got, err := client.GetEscrows(context.Background(), ids)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("len(got) = %d, want 3", len(got))
	}
	for _, id := range ids {
		if _, ok := got[id]; !ok {
			t.Fatalf("id %d missing from result map", id)
		}
	}
	if got[5] != nil {
		t.Fatalf("reclaimed id 5 = %+v, want nil", got[5])
	}
	if got[999] != nil {
		t.Fatalf("unknown id 999 = %+v, want nil", got[999])
	}
	if got[10] == nil || got[10].ConditionRef != known.ConditionRef || got[10].Amount.Cmp(known.Amount) != 0 {
		t.Fatalf("known id 10 = %+v, want %+v", got[10], known)
	}
}

func TestGetEscrowsOrderIndependentOfChunkTiming(t *testing.T) {
	total := MaxGetEscrows*2 + 12 // 3 chunks
	records := make(map[uint64]Escrow, total)
	ids := make([]uint64, total)
	for i := 0; i < total; i++ {
		id := uint64(i + 1)
		ids[i] = id
		records[id] = sampleEscrowForID(id)
	}

	f := &bulkFakeRPC{
		simulateFunc: func(_ context.Context, _ string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
			chunkIDs, err := decodeU64Vec(args[0])
			if err != nil {
				return protocol.SimulateTransactionResponse{}, err
			}
			// Delay earlier chunks more so later chunks always finish first.
			switch {
			case chunkIDs[0] == 1:
				time.Sleep(30 * time.Millisecond)
			case chunkIDs[0] == uint64(MaxGetEscrows+1):
				time.Sleep(15 * time.Millisecond)
			}
			vals := make([]xdr.ScVal, len(chunkIDs))
			for i, id := range chunkIDs {
				val, err := escrowDataScVal(records[id])
				if err != nil {
					return protocol.SimulateTransactionResponse{}, err
				}
				vals[i] = val
			}
			return simulateResponseWithScVal(t, scvVec(vals)), nil
		},
	}
	client := newBulkTestClient(t, f)

	got, err := client.GetEscrows(context.Background(), ids)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != total {
		t.Fatalf("len(got) = %d, want %d", len(got), total)
	}
	for _, id := range ids {
		if got[id] == nil || got[id].ConditionRef != records[id].ConditionRef || got[id].Amount.Cmp(records[id].Amount) != 0 {
			t.Fatalf("got[%d] = %+v, want %+v", id, got[id], records[id])
		}
	}
}

func TestGetEscrowsBoundedConcurrency(t *testing.T) {
	total := MaxGetEscrows * 10 // 10 chunks
	ids := make([]uint64, total)
	for i := 0; i < total; i++ {
		ids[i] = uint64(i + 1)
	}

	var inFlight atomic.Int32
	var maxInFlight atomic.Int32

	f := &bulkFakeRPC{
		simulateFunc: func(_ context.Context, _ string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
			cur := inFlight.Add(1)
			for {
				prev := maxInFlight.Load()
				if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
					break
				}
			}
			time.Sleep(10 * time.Millisecond)
			inFlight.Add(-1)

			chunkIDs, err := decodeU64Vec(args[0])
			if err != nil {
				return protocol.SimulateTransactionResponse{}, err
			}
			vals := make([]xdr.ScVal, len(chunkIDs))
			for i := range chunkIDs {
				vals[i] = scvVoid()
			}
			return simulateResponseWithScVal(t, scvVec(vals)), nil
		},
	}
	client := newBulkTestClient(t, f)

	got, err := client.GetEscrows(context.Background(), ids)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != total {
		t.Fatalf("len(got) = %d, want %d", len(got), total)
	}
	if peak := int(maxInFlight.Load()); peak > maxConcurrentGetEscrowChunks {
		t.Fatalf("max in-flight chunks = %d, exceeds bound %d", peak, maxConcurrentGetEscrowChunks)
	} else if peak < 2 {
		t.Fatalf("max in-flight chunks = %d, expected concurrent execution", peak)
	}
}

func TestGetEscrowsChunkErrorCancelsRemainingAndContextCancellation(t *testing.T) {
	t.Run("chunk error returns typed error and cancels sibling chunks", func(t *testing.T) {
		total := MaxGetEscrows * 4 // 4 chunks
		ids := make([]uint64, total)
		for i := 0; i < total; i++ {
			ids[i] = uint64(i + 1)
		}

		siblingEntered := make(chan struct{}, 1)
		var canceledSiblings atomic.Int32
		f := &bulkFakeRPC{
			simulateFunc: func(ctx context.Context, _ string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
				chunkIDs, err := decodeU64Vec(args[0])
				if err != nil {
					return protocol.SimulateTransactionResponse{}, err
				}
				if chunkIDs[0] == 1 {
					// Wait until at least one sibling chunk is in-flight so we
					// deterministically verify mid-flight cancellation.
					select {
					case <-siblingEntered:
					case <-time.After(2 * time.Second):
						return protocol.SimulateTransactionResponse{}, errors.New("timed out waiting for sibling chunk")
					}
					return protocol.SimulateTransactionResponse{Error: "HostError: Error(Contract, #25)"}, nil
				}
				select {
				case siblingEntered <- struct{}{}:
				default:
				}
				select {
				case <-ctx.Done():
					canceledSiblings.Add(1)
					return protocol.SimulateTransactionResponse{}, ctx.Err()
				case <-time.After(2 * time.Second):
					return protocol.SimulateTransactionResponse{}, errors.New("sibling chunk was not cancelled")
				}
			},
		}
		client := newBulkTestClient(t, f)

		_, err := client.GetEscrows(context.Background(), ids)
		if !errors.Is(err, ErrBatchTooLarge) {
			t.Fatalf("error = %v, want ErrBatchTooLarge", err)
		}
		var contractErr *ContractError
		if !errors.As(err, &contractErr) || contractErr.Code != 25 {
			t.Fatalf("errors.As *ContractError = %v, want code 25", err)
		}
		if canceledSiblings.Load() == 0 {
			t.Fatal("expected sibling chunks to observe context cancellation")
		}
	})

	t.Run("cancelled context returns context.Canceled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		f := &bulkFakeRPC{}
		client := newBulkTestClient(t, f)

		_, err := client.GetEscrows(ctx, []uint64{1, 2, 3})
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("error = %v, want context.Canceled", err)
		}
		if len(f.methods) != 0 {
			t.Fatalf("RPC methods called on cancelled context = %v, want none", f.methods)
		}
	})
}

func TestGetEscrowsDeduplicatesIDs(t *testing.T) {
	// 28 input ids with duplicates collapsing to 24 unique ids -> must make 1 chunk.
	ids := make([]uint64, 0, MaxGetEscrows+4)
	for i := 0; i < MaxGetEscrows; i++ {
		ids = append(ids, uint64(i+1))
	}
	ids = append(ids, 1, 2, 3, 24)

	records := make(map[uint64]Escrow, MaxGetEscrows)
	for i := 0; i < MaxGetEscrows; i++ {
		id := uint64(i + 1)
		records[id] = sampleEscrowForID(id)
	}

	f := &bulkFakeRPC{
		simulateFunc: func(_ context.Context, _ string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
			chunkIDs, err := decodeU64Vec(args[0])
			if err != nil {
				return protocol.SimulateTransactionResponse{}, err
			}
			vals := make([]xdr.ScVal, len(chunkIDs))
			for i, id := range chunkIDs {
				val, err := escrowDataScVal(records[id])
				if err != nil {
					return protocol.SimulateTransactionResponse{}, err
				}
				vals[i] = val
			}
			return simulateResponseWithScVal(t, scvVec(vals)), nil
		},
	}
	client := newBulkTestClient(t, f)

	got, err := client.GetEscrows(context.Background(), ids)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.chunks) != 1 {
		t.Fatalf("chunks = %d, want 1 after deduplicating %d ids to %d unique", len(f.chunks), len(ids), MaxGetEscrows)
	}
	if len(f.chunks[0]) != MaxGetEscrows {
		t.Fatalf("chunk 0 len = %d, want %d", len(f.chunks[0]), MaxGetEscrows)
	}
	if len(got) != MaxGetEscrows {
		t.Fatalf("len(got) = %d, want %d", len(got), MaxGetEscrows)
	}
}

func TestNextEscrowIDAndGetAllowedTokens(t *testing.T) {
	t.Run("NextEscrowID decodes 0 and non-zero", func(t *testing.T) {
		for _, want := range []uint64{0, 42} {
			f := &bulkFakeRPC{
				simulateFunc: func(_ context.Context, method string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
					if method != "next_escrow_id" {
						t.Fatalf("method = %q, want next_escrow_id", method)
					}
					if len(args) != 0 {
						t.Fatalf("args = %d, want 0", len(args))
					}
					return simulateResponseWithScVal(t, scvU64(want)), nil
				},
			}
			client := newBulkTestClient(t, f)
			got, err := client.NextEscrowID(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if got != want {
				t.Fatalf("NextEscrowID() = %d, want %d", got, want)
			}
		}
	})

	t.Run("GetAllowedTokens decodes populated and empty allowlist", func(t *testing.T) {
		tokenA := testContractID
		tokenB := keypair.MustRandom().Address()
		addrA, err := scvAddress(tokenA)
		if err != nil {
			t.Fatal(err)
		}
		addrB, err := scvAddress(tokenB)
		if err != nil {
			t.Fatal(err)
		}

		f := &bulkFakeRPC{
			simulateFunc: func(_ context.Context, method string, args []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
				if method != "get_allowed_tokens" {
					t.Fatalf("method = %q, want get_allowed_tokens", method)
				}
				if len(args) != 0 {
					t.Fatalf("args = %d, want 0", len(args))
				}
				return simulateResponseWithScVal(t, scvVec([]xdr.ScVal{addrA, addrB})), nil
			},
		}
		client := newBulkTestClient(t, f)
		tokens, err := client.GetAllowedTokens(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(tokens, []string{tokenA, tokenB}) {
			t.Fatalf("GetAllowedTokens() = %v, want [%s %s]", tokens, tokenA, tokenB)
		}

		fEmpty := &bulkFakeRPC{
			simulateFunc: func(_ context.Context, method string, _ []xdr.ScVal) (protocol.SimulateTransactionResponse, error) {
				if method != "get_allowed_tokens" {
					t.Fatalf("method = %q, want get_allowed_tokens", method)
				}
				return simulateResponseWithScVal(t, scvVec(nil)), nil
			},
		}
		clientEmpty := newBulkTestClient(t, fEmpty)
		empty, err := clientEmpty.GetAllowedTokens(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if empty == nil || len(empty) != 0 {
			t.Fatalf("GetAllowedTokens() on empty allowlist = %#v, want non-nil empty slice", empty)
		}
	})

	t.Run("methods require signer", func(t *testing.T) {
		client, err := New(Config{ContractID: testContractID})
		if err != nil {
			t.Fatal(err)
		}
		ctx := context.Background()
		if _, err := client.GetEscrows(ctx, []uint64{1}); !errors.Is(err, ErrSignerRequired) {
			t.Fatalf("GetEscrows without signer = %v, want ErrSignerRequired", err)
		}
		if _, err := client.NextEscrowID(ctx); !errors.Is(err, ErrSignerRequired) {
			t.Fatalf("NextEscrowID without signer = %v, want ErrSignerRequired", err)
		}
		if _, err := client.GetAllowedTokens(ctx); !errors.Is(err, ErrSignerRequired) {
			t.Fatalf("GetAllowedTokens without signer = %v, want ErrSignerRequired", err)
		}
	})
}

func TestExtendRefundAfterArgs(t *testing.T) {
	args, err := extendRefundAfterArgs(42, 1_900_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 2 {
		t.Fatalf("extend_refund_after arg count = %d, want 2", len(args))
	}
	if got, err := decodeU64(args[0]); err != nil || got != 42 {
		t.Fatalf("escrow id = %d, %v", got, err)
	}
	if got, err := decodeU64(args[1]); err != nil || got != 1_900_000_000 {
		t.Fatalf("new deadline = %d, %v", got, err)
	}
	if _, err := extendRefundAfterArgs(42, 0); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("zero deadline error = %v, want ErrInvalidArgument", err)
	}
}

func TestRotateReleaserArgs(t *testing.T) {
	current := keypair.MustRandom().Address()
	replacement := keypair.MustRandom().Address()

	args, err := rotateReleaserArgs(7, current, replacement, testContractID)
	if err != nil {
		t.Fatal(err)
	}
	if len(args) != 3 {
		t.Fatalf("rotate_releaser arg count = %d, want 3", len(args))
	}
	if got, err := decodeU64(args[0]); err != nil || got != 7 {
		t.Fatalf("escrow id = %d, %v", got, err)
	}
	if got, err := decodeAddress(args[1]); err != nil || got != current {
		t.Fatalf("caller = %q, %v", got, err)
	}
	if got, err := decodeAddress(args[2]); err != nil || got != replacement {
		t.Fatalf("new releaser = %q, %v", got, err)
	}

	for _, tc := range []struct {
		name string
		next string
	}{
		{name: "empty", next: ""},
		{name: "no-op same releaser", next: current},
		{name: "contract address", next: testContractID},
		{name: "invalid strkey", next: "GNOTANADDRESS"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := rotateReleaserArgs(7, current, tc.next, testContractID); !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("error = %v, want ErrInvalidArgument", err)
			}
		})
	}
}

func TestAuthorizedTwoPartySigners(t *testing.T) {
	source := NewKeypairSignerFromKeypair(keypair.MustRandom(), network.TestNetworkPassphrase)
	other := NewKeypairSignerFromKeypair(keypair.MustRandom(), network.TestNetworkPassphrase)
	third := NewKeypairSignerFromKeypair(keypair.MustRandom(), network.TestNetworkPassphrase)

	client, err := New(Config{ContractID: testContractID, Signer: source})
	if err != nil {
		t.Fatal(err)
	}

	// Same address in both roles deduplicates to a single signer (issue #287).
	same, err := client.authorizedTwoPartySigners(source, source)
	if err != nil {
		t.Fatal(err)
	}
	if len(same) != 1 || same[0].Address() != source.Address() {
		t.Fatalf("same-address signers = %d, want 1 (%s)", len(same), source.Address())
	}

	// Nil signers fall back to Config.Signer and deduplicate.
	nilBoth, err := client.authorizedTwoPartySigners(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(nilBoth) != 1 || nilBoth[0].Address() != source.Address() {
		t.Fatalf("nil signers = %d, want 1", len(nilBoth))
	}

	// Two distinct parties where one is Config.Signer: source first, then other.
	two, err := client.authorizedTwoPartySigners(source, other)
	if err != nil {
		t.Fatal(err)
	}
	if len(two) != 2 || two[0].Address() != source.Address() || two[1].Address() != other.Address() {
		t.Fatalf("two signers = %v, want [source, other]", two)
	}

	// Two distinct parties where neither is Config.Signer: Config.Signer stays fee source.
	three, err := client.authorizedTwoPartySigners(other, third)
	if err != nil {
		t.Fatal(err)
	}
	if len(three) != 3 || three[0].Address() != source.Address() || three[1].Address() != other.Address() || three[2].Address() != third.Address() {
		t.Fatalf("three signers = %v, want [source, other, third]", three)
	}

	// Client without Config.Signer returns ErrSignerRequired when a role is nil.
	noSignerClient, err := New(Config{ContractID: testContractID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := noSignerClient.authorizedTwoPartySigners(nil, other); !errors.Is(err, ErrSignerRequired) {
		t.Fatalf("nil signer without Config.Signer = %v, want ErrSignerRequired", err)
	}
}

func TestPrepareAuthEntriesTwoSigners(t *testing.T) {
	payer := NewKeypairSignerFromKeypair(keypair.MustRandom(), network.TestNetworkPassphrase)
	releaser := NewKeypairSignerFromKeypair(keypair.MustRandom(), network.TestNetworkPassphrase)

	client, err := New(Config{ContractID: testContractID, Signer: payer})
	if err != nil {
		t.Fatal(err)
	}

	makeAuthEntryXDR := func(addr string) string {
		t.Helper()
		scAddr, err := parseScAddress(addr)
		if err != nil {
			t.Fatal(err)
		}
		entry := xdr.SorobanAuthorizationEntry{
			Credentials: xdr.SorobanCredentials{
				Type: xdr.SorobanCredentialsTypeSorobanCredentialsAddress,
				Address: &xdr.SorobanAddressCredentials{
					Address: scAddr,
					Nonce:   12345,
					// Simulation returns unsigned entries with a void signature.
					Signature: xdr.ScVal{Type: xdr.ScValTypeScvVoid},
				},
			},
			RootInvocation: xdr.SorobanAuthorizedInvocation{
				Function: xdr.SorobanAuthorizedFunction{
					Type: xdr.SorobanAuthorizedFunctionTypeSorobanAuthorizedFunctionTypeContractFn,
					ContractFn: &xdr.InvokeContractArgs{
						ContractAddress: client.contractAddress,
						FunctionName:    xdr.ScSymbol("extend_refund_after"),
					},
				},
			},
		}
		encoded, err := xdr.MarshalBase64(entry)
		if err != nil {
			t.Fatal(err)
		}
		return encoded
	}

	t.Run("two distinct signers", func(t *testing.T) {
		rawAuth := []string{
			makeAuthEntryXDR(payer.Address()),
			makeAuthEntryXDR(releaser.Address()),
		}
		sim := protocol.SimulateTransactionResponse{
			LatestLedger: 1000,
			Results:      []protocol.SimulateHostFunctionResult{{AuthXDR: &rawAuth}},
		}
		entries, err := client.prepareAuthEntries(sim, []Signer{payer, releaser}, payer.Address())
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 2 {
			t.Fatalf("entries = %d, want 2", len(entries))
		}
		if entries[0].Credentials.Type != xdr.SorobanCredentialsTypeSorobanCredentialsSourceAccount {
			t.Fatalf("entry 0 credentials = %s, want SourceAccount", entries[0].Credentials.Type)
		}
		if entries[1].Credentials.Type != xdr.SorobanCredentialsTypeSorobanCredentialsAddress {
			t.Fatalf("entry 1 credentials = %s, want Address", entries[1].Credentials.Type)
		}
		if entries[1].Credentials.Address.SignatureExpirationLedger != 1100 {
			t.Fatalf("entry 1 expiration = %d, want 1100", entries[1].Credentials.Address.SignatureExpirationLedger)
		}
		if entries[1].Credentials.Address.Signature.Type != xdr.ScValTypeScvVec {
			t.Fatalf("entry 1 signature type = %s, want ScvVec", entries[1].Credentials.Address.Signature.Type)
		}
	})

	t.Run("same address in both roles needs one signature", func(t *testing.T) {
		rawAuth := []string{makeAuthEntryXDR(payer.Address())}
		sim := protocol.SimulateTransactionResponse{
			LatestLedger: 1000,
			Results:      []protocol.SimulateHostFunctionResult{{AuthXDR: &rawAuth}},
		}
		entries, err := client.prepareAuthEntries(sim, []Signer{payer}, payer.Address())
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 {
			t.Fatalf("entries = %d, want 1", len(entries))
		}
		if entries[0].Credentials.Type != xdr.SorobanCredentialsTypeSorobanCredentialsSourceAccount {
			t.Fatalf("entry 0 credentials = %s, want SourceAccount", entries[0].Credentials.Type)
		}
	})
}
