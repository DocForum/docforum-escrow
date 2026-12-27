package escrow

import (
	"fmt"
	"math/big"
)

// EscrowStatus mirrors the contract's EscrowStatus enum.
type EscrowStatus uint32

const (
	EscrowStatusFunded    EscrowStatus = 0
	EscrowStatusReleased  EscrowStatus = 1
	EscrowStatusRefunded  EscrowStatus = 2
	EscrowStatusCancelled EscrowStatus = 3
)

// String returns the contract's variant name.
func (s EscrowStatus) String() string {
	switch s {
	case EscrowStatusFunded:
		return "Funded"
	case EscrowStatusReleased:
		return "Released"
	case EscrowStatusRefunded:
		return "Refunded"
	case EscrowStatusCancelled:
		return "Cancelled"
	default:
		return fmt.Sprintf("EscrowStatus(%d)", uint32(s))
	}
}

// IsValid reports whether s is a known contract status.
func (s EscrowStatus) IsValid() bool {
	return s <= EscrowStatusCancelled
}

// PayeeShare is one direct recipient and its share of a split release, in
// basis points (out of 10,000). Mirrors the contract's PayeeShare struct
// (ADR 0014).
type PayeeShare struct {
	Payee       string
	BasisPoints uint32
}

// Escrow is everything the contract stores about one escrow, as returned by
// GetEscrow. Amount is a *big.Int because the contract stores an i128; never
// convert it to int64.
type Escrow struct {
	Payer        string
	Payee        string
	Token        string
	Amount       *big.Int
	ConditionRef string
	Releasers    []string
	Threshold    uint32
	// RefundAfter is an optional unix-seconds deadline after which anyone may
	// refund, always back to Payer. nil means no timeout.
	RefundAfter *uint64
	// RefundTo is the destination for refunds (releaser or timeout). Defaults
	// to Payer if not set. Added in ADR 0009.
	RefundTo *string
	// ReleaseNotBefore is an optional ledger timestamp before which release is
	// not allowed. nil means no time lock.
	ReleaseNotBefore *uint64
	// FeeRecipient is the optional protocol-fee recipient, and FeeBps the fee
	// in basis points (0..1000). Both are set at creation and taken off the
	// top at release. nil/0 means no fee. Populated from event snapshots.
	FeeRecipient *string
	FeeBps       *uint32
	NotifyPayee  bool
	Status       EscrowStatus
	// RequiresAcceptance and AcceptedAt are present in EscrowData in current
	// contract versions. They are exposed so callers can decode the full
	// record; older deployments simply leave them zero/nil.
	RequiresAcceptance bool
	AcceptedAt         *uint64
	// Payees lists the direct release recipients and their basis-point shares
	// (ADR 0014). Schema-1 event snapshots do not carry it; schema-2 snapshots
	// do (#291). Older deployments that predate split payouts leave it nil.
	Payees []PayeeShare
	// Attester is the optional 32-byte ed25519 public key authorised to sign
	// attestation-based releases (#42). nil means no attester is configured
	// (or an older deployment that lacks the field). Schema-1 event snapshots
	// do not carry it; schema-2 snapshots do (#291).
	Attester []byte
	// Spender is the third party that funded the escrow through an allowance
	// (create_escrow_from, #116). Only schema-2 event snapshots set it.
	Spender *string
}

// CreateEscrowParams are the arguments for CreateEscrow. Payer is optional: when
// empty, the configured signer's address is used. The signer must be the payer,
// or the contract's payer authorization cannot be satisfied by this call.
type CreateEscrowParams struct {
	// UniqueRef opts into on-chain idempotency for (Payer, ConditionRef).
	// When true, duplicate creates return ErrDuplicateConditionRef and callers
	// can recover the original id with Client.GetUniqueEscrow. The default false
	// keeps the existing create_escrow entry point and behavior unchanged.
	UniqueRef    bool
	Payer        string
	Payee        string
	Token        string
	Amount       *big.Int
	ConditionRef string
	Releaser     string
	RefundAfter  *uint64
	NotifyPayee  bool
	// RefundTo is an optional refund destination distinct from the payer.
	// If set, all refunds (releaser and timeout) go to this address.
	RefundTo *string
	// ReleaseNotBefore is an optional ledger timestamp before which release
	// is not allowed. If set, the escrow cannot be released before this time.
	ReleaseNotBefore *uint64
}

// CreateEscrowResult is returned by CreateEscrow, CreateEscrowWithReleasers,
// CreateEscrowWithReleaseTime, CreateEscrowWithAcceptance,
// CreatePooledEscrow and CreatePooledQuorumEscrow.
type CreateEscrowResult struct {
	EscrowID uint64
	TxHash   string
}

// TxResult is returned by state-changing calls that do not return a value.
type TxResult struct {
	TxHash string
	Ledger uint32
}

// CreateEscrowWithReleasersParams are the arguments for an M-of-N escrow.
type CreateEscrowWithReleasersParams struct {
	// Payer is optional; it defaults to the configured signer's address.
	Payer        string
	Payee        string
	Token        string
	Amount       *big.Int
	ConditionRef string
	Releasers    []string
	Threshold    uint32
	RefundAfter  *uint64
	NotifyPayee  bool
	// RefundTo is an optional refund destination distinct from the payer.
	// If set, all refunds (releaser and timeout) go to this address.
	RefundTo *string
}

// CreateEscrowWithReleaseTimeParams are the arguments for creating an escrow
// with a time-locked release (create_escrow_release_time).
type CreateEscrowWithReleaseTimeParams struct {
	Payer            string
	Payee            string
	Token            string
	Amount           *big.Int
	ConditionRef     string
	Releaser         string
	RefundAfter      *uint64
	NotifyPayee      bool
	RefundTo         *string
	ReleaseNotBefore *uint64
}

// CreateEscrowWithAcceptanceParams are the arguments for an escrow with the
// optional payee-acceptance gate (create_escrow_with_acceptance, issue #25).
// RequiresAcceptance is the contract's `requires_acceptance` flag: pass true to
// gate release on the payee's accept call and to open the payer's cancel
// window; false creates exactly the same escrow as CreateEscrow.
type CreateEscrowWithAcceptanceParams struct {
	// Payer is optional; it defaults to the configured signer's address.
	Payer              string
	Payee              string
	Token              string
	Amount             *big.Int
	ConditionRef       string
	Releaser           string
	RefundAfter        *uint64
	RequiresAcceptance bool
	// RefundTo is an optional refund destination distinct from the payer.
	RefundTo *string
}

// CreatePooledEscrowParams are the arguments for a pooled escrow: one
// agreement funded by many contributors (create_pooled_escrow, issue #113 and
// docs/adr/0011; or create_pooled_release_deadline when ReleaseDeadline is set,
// issue #288). FundingTarget is in raw token units and must be positive;
// FundingDeadline is unix seconds and must be in the future. If ReleaseDeadline
// is set, it must be strictly after FundingDeadline. The creator funds nothing
// at creation.
type CreatePooledEscrowParams struct {
	// Creator is optional; it defaults to the configured signer's address.
	Creator         string
	Payee           string
	Token           string
	FundingTarget   *big.Int
	ConditionRef    string
	Releaser        string
	FundingDeadline uint64
	// ReleaseDeadline is an optional unix-seconds deadline strictly after
	// FundingDeadline. When set, CreatePooledEscrow routes to
	// create_pooled_release_deadline so contributors can claim_refund if a
	// fully funded pool is not released in time; when nil, it calls
	// create_pooled_escrow for backward compatibility with older deployments.
	ReleaseDeadline *uint64
}

// CreatePooledQuorumEscrowParams are the arguments for a pooled escrow settled
// by an M-of-N releaser set (create_pooled_quorum_escrow, issue #290). It takes
// the same funding rules as CreatePooledEscrow, with 1..10 distinct releasers
// and 1 <= Threshold <= len(Releasers); a fully funded round requires Threshold
// approvals through ReleaseWithApprovals.
type CreatePooledQuorumEscrowParams struct {
	// Creator is optional; it defaults to the configured signer's address.
	Creator         string
	Payee           string
	Token           string
	FundingTarget   *big.Int
	ConditionRef    string
	Releasers       []string
	Threshold       uint32
	FundingDeadline uint64
}

// PooledData is a pooled escrow's immutable funding configuration, as returned
// by GetPooled. The aggregate funded amount is Escrow.Amount (from GetEscrow).
type PooledData struct {
	FundingTarget   *big.Int
	FundingDeadline uint64
	// ReleaseDeadline is the optional unix-seconds deadline set with
	// create_pooled_release_deadline (issue #288). Once it passes on an
	// unreleased pool, contributors can claim_refund even if the target was
	// reached, so a lost releaser key cannot lock the pool. nil means no
	// release deadline, and is also what a deployment predating #288 (no
	// release_deadline field) decodes to.
	ReleaseDeadline *uint64
}

// Contribution is one payer's record on a pooled escrow, as returned by
// GetContribution. Amount accumulates every accepted contribution and
// Refunded is set once that payer has claimed their refund.
type Contribution struct {
	Amount   *big.Int
	Refunded bool
}

// CreateItem is one escrow in a batched create_escrows call. It mirrors the
// single-escrow creation parameters minus the batch-wide payer.
type CreateItem struct {
	Payee        string
	Token        string
	Amount       *big.Int
	ConditionRef string
	Releaser     string
	RefundAfter  *uint64
}

// CreateEscrowsParams are the arguments for CreateEscrows. Payer is optional;
// it defaults to (and must match) the configured signer, which authorizes the
// whole batch once.
type CreateEscrowsParams struct {
	Payer string
	Items []CreateItem
}

// CreateEscrowsResult is returned by CreateEscrows. EscrowIDs is in input
// order across every chunk; TxHashes has one entry per transaction sent
// (len(Items) / MaxBatchSize, rounded up). When a later chunk fails, both
// slices describe only the chunks that committed before the failure, and the
// returned error is the failing chunk's error.
type CreateEscrowsResult struct {
	EscrowIDs []uint64
	TxHashes  []string
}

// SettleAction is one of settle_many's two operations: Release pays the
// escrow's stored payee, Refund returns the funds to the stored refund
// destination. It mirrors the contract's SettleAction enum.
type SettleAction uint32

const (
	SettleRelease SettleAction = 0
	SettleRefund  SettleAction = 1
)

// String returns the contract's variant name.
func (a SettleAction) String() string {
	switch a {
	case SettleRelease:
		return "Release"
	case SettleRefund:
		return "Refund"
	default:
		return fmt.Sprintf("SettleAction(%d)", uint32(a))
	}
}

// IsValid reports whether a is a known settle action.
func (a SettleAction) IsValid() bool {
	return a == SettleRelease || a == SettleRefund
}

// SettleOp is one operation in a settle_many call.
type SettleOp struct {
	EscrowID uint64
	Action   SettleAction
}

// SettleOpResult is the contract's per-op outcome, always in input order.
// Err is nil when the contract settled that escrow; a non-nil Err is the
// contract's rejection (for example *ContractError Unauthorized or NotFunded)
// and means the escrow was not touched.
type SettleOpResult struct {
	EscrowID uint64
	Action   SettleAction
	Err      error
}

// OK reports whether the contract settled this op.
func (r SettleOpResult) OK() bool {
	return r.Err == nil
}

// SettleManyResult is returned by SettleMany. Results has one entry per input
// op, in input order, across every chunk. TxHashes has one entry per
// transaction sent. When a later chunk fails, both slices describe only the
// chunks that committed before the failure, and the returned error is the
// failing chunk's error — a per-op rejection inside a successful chunk is in
// Results, never in the returned error.
type SettleManyResult struct {
	Results  []SettleOpResult
	TxHashes []string
}

// VestingSchedule is a linear vesting schedule, as stored by the contract's
// create_streamed_escrow (ADR 0012). Start and End are ledger timestamps in
// unix seconds: nothing vests before Start, the full amount is vested at End,
// and it vests linearly in between. Cliff, when set, is a timestamp inside
// [Start, End] before which nothing is claimable; at the cliff the amount
// accrued since Start becomes claimable at once.
type VestingSchedule struct {
	Start uint64
	End   uint64
	Cliff *uint64
}

// Validate applies the same rule as the contract's InvalidVestingSchedule
// check: Start must be before End, and any Cliff must lie within [Start, End].
// The error is errors.Is-able to both ErrInvalidVestingSchedule and
// ErrInvalidArgument, so callers can handle a client-side rejection the same
// way as the contract's.
func (s VestingSchedule) Validate() error {
	if s.Start >= s.End {
		return fmt.Errorf("%w: %w: Start (%d) must be before End (%d)", ErrInvalidArgument, ErrInvalidVestingSchedule, s.Start, s.End)
	}
	if s.Cliff != nil && (*s.Cliff < s.Start || *s.Cliff > s.End) {
		return fmt.Errorf("%w: %w: Cliff (%d) must be within [Start (%d), End (%d)]", ErrInvalidArgument, ErrInvalidVestingSchedule, *s.Cliff, s.Start, s.End)
	}
	return nil
}

// CreateStreamedEscrowParams are the arguments for CreateStreamedEscrow. Payer
// is optional: when empty, the configured signer's address is used, and it
// must match the signer. Amount is the fixed total that vests along Schedule.
type CreateStreamedEscrowParams struct {
	Payer        string
	Payee        string
	Token        string
	Amount       *big.Int
	ConditionRef string
	// Releaser is the address authorized to settle (release or refund) what
	// has not been withdrawn.
	Releaser string
	// RefundAfter is an optional unix-seconds deadline after which anyone may
	// refund. nil means no timeout.
	RefundAfter *uint64
	Schedule    VestingSchedule
}

// VestingInfo is a stream's vesting state, as returned by GetVesting. The
// amounts are *big.Int because the contract stores i128 values; never convert
// them to int64. VestedAmount is computed at the ledger time of the read.
// ClaimableAmount is VestedAmount minus WithdrawnAmount while the stream is
// Funded, and zero once it has settled.
type VestingInfo struct {
	Schedule        VestingSchedule
	TotalAmount     *big.Int
	VestedAmount    *big.Int
	WithdrawnAmount *big.Int
	ClaimableAmount *big.Int
}

// WithdrawResult is returned by Withdraw: the amount the contract paid to the
// payee and the transaction that did it.
type WithdrawResult struct {
	Amount *big.Int
	TxHash string
	Ledger uint32
}

// CreateScheduleParams are the arguments for CreateSchedule (`create_schedule`,
// issue #115, ADR 0015). Payer is optional: when empty, the configured signer's
// address is used, and it must match the signer. Nothing is funded at creation;
// the payer separately grants a SEP-41 allowance to the escrow contract via
// ApproveScheduleAllowance, and any keeper then calls FundNext when periods
// become due.
type CreateScheduleParams struct {
	// Payer is optional; it defaults to (and must match) the configured signer.
	Payer string
	// Payee receives funds when each period escrow is released.
	Payee string
	// Token is the SEP-41 token pulled for each period.
	Token string
	// Amount is the raw token amount pulled for each period (i128, must be positive).
	Amount *big.Int
	// ConditionRef is an opaque reference stored verbatim on every period
	// escrow (public on-chain forever, at most 64 UTF-8 bytes).
	ConditionRef string
	// Releaser is the single releaser of every period escrow.
	Releaser string
	// RefundAfterSeconds is an optional relative refund window in seconds,
	// applied to each period escrow at funding time (refund_after = funding
	// ledger timestamp + RefundAfterSeconds). nil means no timeout refund.
	RefundAfterSeconds *uint64
	// PeriodSeconds is the number of seconds between period due times. Must be nonzero.
	PeriodSeconds uint64
	// TotalPeriods is the total number of periods the schedule funds. Must be nonzero.
	TotalPeriods uint32
	// FirstDue is the ledger timestamp (unix seconds) when the first period
	// becomes due. A timestamp already passed allows FundNext immediately.
	FirstDue uint64
}

// CreateScheduleResult is returned by CreateSchedule.
type CreateScheduleResult struct {
	ScheduleID uint64
	TxHash     string
}

// RecurringSchedule mirrors the contract's RecurringSchedule struct field for
// field, as returned by GetSchedule (issue #115, ADR 0015). Amount is a
// *big.Int because the contract stores an i128; never convert it to int64.
type RecurringSchedule struct {
	// Payer is the address whose SEP-41 allowance funds each period and the
	// only address allowed to cancel the schedule.
	Payer string
	// Payee is the recipient of every period escrow.
	Payee string
	// Token is the SEP-41 token contract pulled each period.
	Token string
	// Amount is the raw token amount pulled for each period (i128).
	Amount *big.Int
	// ConditionRef is the opaque reference copied onto every period escrow.
	ConditionRef string
	// Releaser is the single releaser of every period escrow.
	Releaser string
	// RefundAfterSeconds is the relative refund window in seconds applied to
	// each period escrow when it is funded, or nil for no refund deadline.
	RefundAfterSeconds *uint64
	// PeriodSeconds is the interval in seconds between consecutive period due times.
	PeriodSeconds uint64
	// TotalPeriods is the total number of periods the schedule will fund.
	TotalPeriods uint32
	// PeriodsFunded is the count of periods already funded.
	PeriodsFunded uint32
	// NextDue is the ledger timestamp (unix seconds) when the next period
	// becomes due. Advances by PeriodSeconds on each FundNext.
	NextDue uint64
	// Cancelled is true once the payer has called CancelSchedule; a cancelled
	// schedule never funds again.
	Cancelled bool
}
