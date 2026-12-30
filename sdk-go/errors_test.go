package escrow

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/stellar/go-stellar-sdk/xdr"
)

// contractSourcePath resolves a path relative to the sdk-go directory, so the
// tests can read the contract's Rust sources (which live one level up, in the
// repo root). In a vendored copy of the SDK those files are absent; the tests
// skip in that case unless CI is set, where they must fail loudly.
func contractSourcePath(elem ...string) string {
	parts := append([]string{".."}, elem...)
	return filepath.Join(parts...)
}

// parseContractErrors reads contracts/escrow/src/errors.rs and returns the
// code -> name map the contract's Error enum defines.
func parseContractErrors(path string) (map[uint32]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	out := map[uint32]string{}
	// A variant line looks like `    NotFound = 1,` (doc comments live on
	// their own lines and are skipped). The closing brace of the enum and any
	// other line do not match.
	re := regexp.MustCompile(`^\s*([A-Z][A-Za-z0-9_]*)\s*=\s*(\d+)\s*,?\s*$`)
	for _, line := range strings.Split(string(data), "\n") {
		m := re.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		code, err := strconv.ParseUint(m[2], 10, 32)
		if err != nil {
			continue
		}
		out[uint32(code)] = m[1]
	}
	return out, nil
}

// parseContractConstants reads contracts/escrow/src/constants.rs and returns
// the name -> value map for `pub const NAME: u32 = value;` definitions.
func parseContractConstants(path string) (map[string]uint32, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	out := map[string]uint32{}
	re := regexp.MustCompile(`pub const ([A-Z][A-Z0-9_]*)\s*:\s*u32\s*=\s*([0-9][0-9_]*)\s*;`)
	for _, m := range re.FindAllStringSubmatch(string(data), -1) {
		raw := strings.ReplaceAll(m[2], "_", "")
		v, err := strconv.ParseUint(raw, 10, 32)
		if err != nil {
			continue
		}
		out[m[1]] = uint32(v)
	}
	return out, nil
}

func TestContractErrorCodeMapping(t *testing.T) {
	want := map[uint32]string{
		1:     "NotFound",
		2:     "InvalidAmount",
		3:     "Unauthorized",
		4:     "NotFunded",
		5:     "InvalidRefundAfter",
		6:     "BalanceMismatch",
		7:     "ConditionRefTooLong",
		8:     "DisallowedToken",
		9:     "CallbackFailed",
		12:    "Overflow",
		13:    "InvalidThreshold",
		14:    "TooManyReleasers",
		15:    "ThresholdNotMet",
		16:    "DuplicateApprover",
		17:    "DuplicateReleaser",
		18:    "AcceptanceRequired",
		19:    "AcceptanceNotConfigured",
		20:    "AlreadyAccepted",
		21:    "InvalidRefundTo",
		22:    "InvalidReleaseNotBefore",
		23:    "ReleaseTooEarly",
		24:    "InvalidReleaser",
		25:    "BatchTooLarge",
		26:    "NotPooled",
		27:    "FundingDeadlinePassed",
		28:    "FundingTargetReached",
		29:    "FundingIncomplete",
		30:    "RefundNotOpen",
		31:    "AlreadyRefunded",
		32:    "NoContribution",
		33:    "NotSupportedForPooled",
		34:    "InvalidFundingDeadline",
		35:    "InvalidFee",
		36:    "Undeliverable",
		37:    "InvalidNewPayee",
		38:    "Paused",
		39:    "AlreadyPaused",
		40:    "NotPaused",
		41:    "InvalidPayeeList",
		42:    "TooManyPayees",
		43:    "DuplicatePayee",
		44:    "InvalidBasisPoints",
		45:    "SplitAmountOverflow",
		46:    "InvalidRefundExtension",
		47:    "PoolInsufficient",
		48:    "NotStreamed",
		49:    "InvalidVestingSchedule",
		50:    "NothingToWithdraw",
		51:    "StreamTopUpUnsupported",
		52:    "InvalidSettlementAmount",
		53:    "SettlementNotSupported",
		54:    "AttesterNotConfigured",
		55:    "ScheduleTooEarly",
		56:    "ScheduleComplete",
		57:    "ScheduleCancelled",
		58:    "AllowanceExhausted",
		59:    "InvalidSchedule",
		60:    "DuplicateConditionRef",
		61:    "InvalidReleaseDeadline",
		2100:  "NotMilestone",
		2101:  "InvalidMilestoneSchedule",
		2102:  "InvalidMilestoneIndex",
		2103:  "MilestoneAlreadyReleased",
		2104:  "MilestoneTopUpUnsupported",
		11700: "MigrationNotAllowed",
		11701: "MigrationInvalidSource",
		4501:  "SplitPayeeTransferUnsupported",
		5600:  "TokenCapExceeded",
	}
	for code, name := range want {
		err := NewContractError(code)
		if err.Code != code || err.Name != name {
			t.Fatalf("NewContractError(%d) = %#v, want name %q", code, err, name)
		}
	}

	unknown := NewContractError(999)
	if unknown.Code != 999 || unknown.Name != "UnknownContractError" {
		t.Fatalf("unknown code = %#v", unknown)
	}
}

func TestContractErrorIsAndAs(t *testing.T) {
	wrapped := fmt.Errorf("release failed: %w", NewContractError(3))
	if !errors.Is(wrapped, ErrUnauthorized) {
		t.Fatal("errors.Is did not match ErrUnauthorized")
	}
	if errors.Is(wrapped, ErrNotFound) {
		t.Fatal("errors.Is matched the wrong contract error")
	}

	var contractErr *ContractError
	if !errors.As(wrapped, &contractErr) {
		t.Fatal("errors.As did not extract *ContractError")
	}
	if contractErr.Code != 3 || contractErr.Name != "Unauthorized" {
		t.Fatalf("extracted %#v", contractErr)
	}

	if got := ErrNotFound.Error(); !strings.Contains(got, "NotFound") {
		t.Fatalf("ErrNotFound.Error() = %q", got)
	}
}

func TestParseSimulationError(t *testing.T) {
	tests := []struct {
		message string
		target  error
	}{
		{"HostError: Error(Contract, #1)", ErrNotFound},
		{"simulation failed: Error(Contract, #7)", ErrConditionRefTooLong},
		{"host error: error(contract, #20)", ErrAlreadyAccepted},
		{"contract code: 15", ErrThresholdNotMet},
	}
	for _, test := range tests {
		err := parseSimulationError(test.message)
		if !errors.Is(err, test.target) {
			t.Fatalf("parseSimulationError(%q) = %v, want %v", test.message, err, test.target)
		}
	}

	err := parseSimulationError("HostError: Error(WasmVm, MissingValue)")
	if !errors.Is(err, ErrSimulationFailed) {
		t.Fatalf("non-contract simulation error = %v", err)
	}
}

func TestContractCodeFromScValRecurses(t *testing.T) {
	code := xdr.Uint32(13)
	errorVal, err := xdr.NewScVal(xdr.ScValTypeScvError, xdr.ScError{
		Type:         xdr.ScErrorTypeSceContract,
		ContractCode: &code,
	})
	if err != nil {
		t.Fatal(err)
	}
	nested := scvVec([]xdr.ScVal{
		scvString("context"),
		scvMap([]xdr.ScMapEntry{{Key: scvSymbol("error"), Val: errorVal}}),
	})
	got, ok := contractCodeFromScVal(nested)
	if !ok || got != 13 {
		t.Fatalf("contractCodeFromScVal = %d, %v", got, ok)
	}
}

func TestContractCodeFromDiagnosticEvents(t *testing.T) {
	code := xdr.Uint32(9)
	errorVal, err := xdr.NewScVal(xdr.ScValTypeScvError, xdr.ScError{
		Type:         xdr.ScErrorTypeSceContract,
		ContractCode: &code,
	})
	if err != nil {
		t.Fatal(err)
	}
	events := []xdr.DiagnosticEvent{{
		Event: xdr.ContractEvent{
			Type: xdr.ContractEventTypeDiagnostic,
			Body: xdr.ContractEventBody{
				V: 0,
				V0: &xdr.ContractEventV0{
					Topics: []xdr.ScVal{scvSymbol("error")},
					Data:   errorVal,
				},
			},
		},
	}}
	got, ok := contractCodeFromDiagnosticEvents(events)
	if !ok || got != 9 {
		t.Fatalf("contractCodeFromDiagnosticEvents = %d, %v", got, ok)
	}

	encoded := make([]string, 0, 1)
	raw, err := xdr.MarshalBase64(events[0])
	if err != nil {
		t.Fatal(err)
	}
	encoded = append(encoded, raw)
	got, ok = contractCodeFromDiagnosticXDR(encoded)
	if !ok || got != 9 {
		t.Fatalf("contractCodeFromDiagnosticXDR = %d, %v", got, ok)
	}
}

func TestReturnValueFromMeta(t *testing.T) {
	meta := xdr.TransactionMeta{
		V: 3,
		V3: &xdr.TransactionMetaV3{
			SorobanMeta: &xdr.SorobanTransactionMeta{
				ReturnValue: scvU64(44),
			},
		},
	}
	encoded, err := xdr.MarshalBase64(meta)
	if err != nil {
		t.Fatal(err)
	}
	value, err := returnValueFromMeta(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if value == nil {
		t.Fatal("returnValueFromMeta returned nil")
	}
	got, err := decodeU64(*value)
	if err != nil || got != 44 {
		t.Fatalf("return value = %d, %v", got, err)
	}
}

func TestLifecycleContractErrors(t *testing.T) {
	// Issue #340: accept/cancel/transfer_payee map these four codes.
	for _, want := range []struct {
		code uint32
		err  error
	}{
		{18, ErrAcceptanceRequired},
		{19, ErrAcceptanceNotConfigured},
		{20, ErrAlreadyAccepted},
		{37, ErrInvalidNewPayee},
	} {
		if err := NewContractError(want.code); !errors.Is(err, want.err) {
			t.Fatalf("code %d does not match its sentinel", want.code)
		}
	}
	// Issue #341: pooled escrows map codes 26-34.
	for _, want := range []struct {
		code uint32
		err  error
	}{
		{26, ErrNotPooled},
		{27, ErrFundingDeadlinePassed},
		{28, ErrFundingTargetReached},
		{29, ErrFundingIncomplete},
		{30, ErrRefundNotOpen},
		{31, ErrAlreadyRefunded},
		{32, ErrNoContribution},
		{33, ErrNotSupportedForPooled},
		{34, ErrInvalidFundingDeadline},
	} {
		if err := NewContractError(want.code); !errors.Is(err, want.err) {
			t.Fatalf("code %d does not match its sentinel", want.code)
		}
	}
	// Issue #344: chunking past the contract's limit is a typed error.
	if !errors.Is(NewContractError(25), ErrBatchTooLarge) {
		t.Fatal("code 25 does not match ErrBatchTooLarge")
	}
}

func TestStatusDecoding(t *testing.T) {
	for _, status := range []EscrowStatus{EscrowStatusFunded, EscrowStatusReleased, EscrowStatusRefunded, EscrowStatusCancelled} {
		got, err := decodeStatus(scvStatus(status))
		if err != nil || got != status {
			t.Fatalf("decodeStatus(%s) = %v, %v", status, got, err)
		}
	}
	if _, err := decodeStatus(scvVec([]xdr.ScVal{scvSymbol("Settled")})); err == nil {
		t.Fatal("decodeStatus accepted an unknown status")
	}
	if _, err := decodeStatus(scvU32(uint32(EscrowStatusFunded))); err == nil {
		t.Fatal("decodeStatus accepted a bare integer")
	}
	if EscrowStatusFunded.String() != "Funded" || !EscrowStatusRefunded.IsValid() {
		t.Fatal("status String/IsValid failed")
	}
}

func TestScheduleErrorMappingAndTerminal(t *testing.T) {
	// Issue #574: schedule error codes 55 (wait) vs 56/57 (stop).
	cases := []struct {
		code     uint32
		name     string
		sentinel error
		terminal bool
	}{
		{55, "ScheduleTooEarly", ErrScheduleTooEarly, false},
		{56, "ScheduleComplete", ErrScheduleComplete, true},
		{57, "ScheduleCancelled", ErrScheduleCancelled, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := parseSimulationError(fmt.Sprintf("HostError: Error(Contract, #%d)", tc.code))
			if !errors.Is(err, tc.sentinel) {
				t.Fatalf("errors.Is(%v, %v) = false", err, tc.sentinel)
			}
			var contractErr *ContractError
			if !errors.As(err, &contractErr) || contractErr.Code != tc.code || contractErr.Name != tc.name {
				t.Fatalf("errors.As = %#v, want code=%d name=%q", contractErr, tc.code, tc.name)
			}
			if got := IsScheduleTerminal(err); got != tc.terminal {
				t.Fatalf("IsScheduleTerminal(%v) = %v, want %v", err, got, tc.terminal)
			}
		})
	}

	// Wait vs stop are distinct under errors.Is, and non-schedule errors are not terminal.
	if errors.Is(ErrScheduleTooEarly, ErrScheduleComplete) || errors.Is(ErrScheduleTooEarly, ErrScheduleCancelled) {
		t.Fatal("ErrScheduleTooEarly matched a terminal schedule error")
	}
	if IsScheduleTerminal(ErrNotFound) || IsScheduleTerminal(nil) {
		t.Fatal("non-schedule error reported as schedule-terminal")
	}
}

// TestContractErrorMapMatchesContract (issue #580) fails when the hand-maintained
// contractErrorNames map drifts from the contract's Error enum. It reads the
// canonical source (contracts/escrow/src/errors.rs) and asserts the two maps
// have exactly the same code -> name pairs in both directions.
func TestContractErrorMapMatchesContract(t *testing.T) {
	path := contractSourcePath("contracts", "escrow", "src", "errors.rs")
	contract, err := parseContractErrors(path)
	if err != nil {
		if os.Getenv("CI") != "" {
			t.Fatalf("CI: cannot read %s: %v", path, err)
		}
		t.Skipf("skipping: contract error source not available at %s: %v", path, err)
	}
	for code, name := range contract {
		got, ok := contractErrorNames[code]
		if !ok {
			t.Errorf("contract error %d (%q) is missing from sdk-go contractErrorNames", code, name)
			continue
		}
		if got != name {
			t.Errorf("contract error %d: contract name %q, sdk-go name %q", code, name, got)
		}
	}
	for code, name := range contractErrorNames {
		if _, ok := contract[code]; !ok {
			t.Errorf("sdk-go contractErrorNames has %d (%q) which is not in the contract", code, name)
		}
	}
}

// TestSdkLimitsMatchContract (issue #580) fails when MaxBatchSize or
// MaxSettleOps drift from the contract's MAX_BATCH_SIZE / MAX_SETTLE_OPS in
// contracts/escrow/src/constants.rs.
func TestSdkLimitsMatchContract(t *testing.T) {
	path := contractSourcePath("contracts", "escrow", "src", "constants.rs")
	contract, err := parseContractConstants(path)
	if err != nil {
		if os.Getenv("CI") != "" {
			t.Fatalf("CI: cannot read %s: %v", path, err)
		}
		t.Skipf("skipping: contract constants source not available at %s: %v", path, err)
	}
	if got, want := uint32(MaxBatchSize), contract["MAX_BATCH_SIZE"]; got != want {
		t.Errorf("MaxBatchSize = %d, contract MAX_BATCH_SIZE = %d", got, want)
	}
	if got, want := uint32(MaxSettleOps), contract["MAX_SETTLE_OPS"]; got != want {
		t.Errorf("MaxSettleOps = %d, contract MAX_SETTLE_OPS = %d", got, want)
	}
}
