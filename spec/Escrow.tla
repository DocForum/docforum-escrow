------------------------------ MODULE Escrow ------------------------------

EXTENDS Integers, FiniteSets

CONSTANTS
  Actors,
  Payer,
  Payee,
  PayeeSet,
  Releaser,
  Stranger,
  RefundTo,
  MaxAmount,
  MaxTime,
  MaxThreshold,
  QuorumSet,
  QuorumThreshold

VARIABLES
  state,
  ledgerTime,
  amount,
  payerVar,
  payeeVar,
  releaserSet,
  threshold,
  refundAfter,
  releaseNotBefore,
  refundToVar,
  requiresAcceptance,
  accepted,
  payeeSet,
  paidTo,
  totalFunded,
  paidPayee,
  paidRefund,
  settledSplit

StatusSet == {"None", "Funded", "Released", "Refunded", "Cancelled"}
NoDeadline == -1

vars == <<state, ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

TypeOK ==
  /\ state \in StatusSet
  /\ ledgerTime \in 0..MaxTime
  /\ amount \in 0..MaxAmount
  /\ payerVar \in Actors
  /\ payeeVar \in Actors
  /\ releaserSet \subseteq Actors
  /\ threshold \in 1..MaxThreshold
  /\ refundAfter \in ({NoDeadline} \union 0..MaxTime)
  /\ releaseNotBefore \in ({NoDeadline} \union 0..MaxTime)
  /\ refundToVar \in Actors
  /\ requiresAcceptance \in BOOLEAN
  /\ accepted \in BOOLEAN
  /\ payeeSet \subseteq Actors
  /\ paidTo \subseteq Actors
  /\ totalFunded \in 0..MaxAmount
  /\ paidPayee \in 0..MaxAmount
  /\ paidRefund \in 0..MaxAmount
  /\ settledSplit \in BOOLEAN

Init ==
  /\ state = "None"
  /\ ledgerTime = 0
  /\ amount = 0
  /\ payerVar = Payer
  /\ payeeVar = Payee
  /\ releaserSet = {Releaser}
  /\ threshold = 1
  /\ refundAfter = NoDeadline
  /\ releaseNotBefore = NoDeadline
  /\ refundToVar = RefundTo
  /\ requiresAcceptance = FALSE
  /\ accepted = FALSE
  /\ payeeSet = {}
  /\ paidTo = {}
  /\ totalFunded = 0
  /\ paidPayee = 0
  /\ paidRefund = 0
  /\ settledSplit = FALSE

\* create_escrow / create_quorum_escrow. The deadline is optional and, like the
\* contract, must lie strictly in the future (never already passed or "now").
\* A single-releaser escrow and a quorum escrow are both reachable, so the
\* quorum and amendment actions below are exercised, not vacuous.
CreateEscrow ==
  /\ state = "None"
  /\ amount' \in 1..MaxAmount
  /\ payerVar' = Payer
  /\ payeeVar' = Payee
  /\ Payee \in PayeeSet
  /\ payeeSet' \in {{Payee}, PayeeSet}
  /\ paidTo' = {}
  /\ totalFunded' = amount'
  /\ paidPayee' = 0
  /\ paidRefund' = 0
  /\ settledSplit' = FALSE
  /\ \/ (releaserSet' = {Releaser} /\ threshold' = 1)
     \/ (releaserSet' = QuorumSet /\ threshold' = QuorumThreshold)
  /\ refundToVar' = RefundTo
  /\ requiresAcceptance' = FALSE
  /\ accepted' = FALSE
  /\ refundAfter' \in ({NoDeadline} \union (ledgerTime + 1 .. MaxTime))
  /\ releaseNotBefore' = NoDeadline
  /\ state' = "Funded"
  /\ UNCHANGED ledgerTime

AdvanceLedger ==
  /\ ledgerTime < MaxTime
  /\ ledgerTime' = ledgerTime + 1
  /\ UNCHANGED <<state, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

ReleaseEscrow(caller) ==
  /\ state = "Funded"
  /\ caller \in releaserSet
  /\ threshold = 1
  /\ (releaseNotBefore = NoDeadline \/ ledgerTime >= releaseNotBefore)
  /\ (requiresAcceptance => accepted)
  /\ state' = "Released"
  /\ paidTo' = payeeSet
  /\ paidPayee' = amount
  /\ paidRefund' = 0
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

RefundEscrow(caller) ==
  /\ state = "Funded"
  /\ caller \in releaserSet
  /\ threshold = 1
  /\ (refundAfter = NoDeadline \/ ledgerTime < refundAfter)
  /\ state' = "Refunded"
  /\ paidTo' = {refundToVar}
  /\ paidPayee' = 0
  /\ paidRefund' = amount
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

PayeeRefund(caller) ==
  /\ state = "Funded"
  /\ caller = payeeVar
  /\ state' = "Refunded"
  /\ paidTo' = {refundToVar}
  /\ paidPayee' = 0
  /\ paidRefund' = amount
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

TimeoutRefund(caller) ==
  /\ state = "Funded"
  /\ refundAfter # NoDeadline
  /\ ledgerTime >= refundAfter
  /\ caller \in Actors
  /\ state' = "Refunded"
  /\ paidTo' = {refundToVar}
  /\ paidPayee' = 0
  /\ paidRefund' = amount
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

ReleaseWithApprovals(approvers) ==
  /\ state = "Funded"
  /\ threshold > 1
  /\ approvers \subseteq releaserSet
  /\ Cardinality(approvers) >= threshold
  /\ (releaseNotBefore = NoDeadline \/ ledgerTime >= releaseNotBefore)
  /\ (requiresAcceptance => accepted)
  /\ state' = "Released"
  /\ paidTo' = payeeSet
  /\ paidPayee' = amount
  /\ paidRefund' = 0
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

RefundWithApprovals(approvers) ==
  /\ state = "Funded"
  /\ threshold > 1
  /\ approvers \subseteq releaserSet
  /\ Cardinality(approvers) >= threshold
  /\ state' = "Refunded"
  /\ paidTo' = {refundToVar}
  /\ paidPayee' = 0
  /\ paidRefund' = amount
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

CancelEscrow(caller) ==
  /\ state = "Funded"
  /\ caller = payerVar
  /\ requiresAcceptance = TRUE
  /\ accepted = FALSE
  /\ state' = "Cancelled"
  /\ paidTo' = {refundToVar}
  /\ paidPayee' = 0
  /\ paidRefund' = amount
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded, settledSplit>>

AcceptEscrow(caller) ==
  /\ state = "Funded"
  /\ requiresAcceptance = TRUE
  /\ caller = payeeVar
  /\ accepted = FALSE
  /\ accepted' = TRUE
  /\ state' = "Funded"
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

TransferPayee(currentPayee, newPayee) ==
  /\ state = "Funded"
  /\ currentPayee = payeeVar
  /\ newPayee \in Actors
  /\ newPayee # payerVar
  /\ Cardinality(payeeSet) = 1
  /\ payeeVar' = newPayee
  /\ UNCHANGED <<state, ledgerTime, amount, payerVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>


\* Mirrors top_up.rs for a plain (non-pooled, non-vesting) escrow: only the
\* original payer, only while Funded, positive delta. Pause is not modelled
\* (see spec/README.md), so there is no pause guard here. The MaxAmount bound
\* keeps TLC finite; the contract bound is checked i128 addition.
TopUp(caller, delta) ==
  /\ state = "Funded"
  /\ caller = payerVar
  /\ delta > 0
  /\ amount + delta <= MaxAmount
  /\ amount' = amount + delta
  /\ totalFunded' = totalFunded + delta
  /\ UNCHANGED <<state, ledgerTime, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, paidPayee, paidRefund, settledSplit>>

\* Mirrors settle.rs: single releaser (check_single_caller), single payee,
\* 0 <= payeeAmount <= amount, same release-time and acceptance gates as
\* release. The remainder goes to refundToVar only. Terminal: state leaves
\* Funded, so no second settle (or any other settlement) can follow.
Settle(caller, payeeAmount) ==
  /\ state = "Funded"
  /\ caller \in releaserSet
  /\ threshold = 1
  /\ Cardinality(payeeSet) = 1
  /\ payeeAmount >= 0
  /\ payeeAmount <= amount
  /\ (releaseNotBefore = NoDeadline \/ ledgerTime >= releaseNotBefore)
  /\ (requiresAcceptance => accepted)
  /\ state' = "Released"
  /\ paidPayee' = payeeAmount
  /\ paidRefund' = amount - payeeAmount
  /\ paidTo' = (IF payeeAmount > 0 THEN {payeeVar} ELSE {})
               \union (IF amount - payeeAmount > 0 THEN {refundToVar} ELSE {})
  /\ settledSplit' = TRUE
  /\ UNCHANGED <<ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, totalFunded>>

\* extend_refund_after (contracts/escrow/src/refund_extension.rs, ADR 0004).
\* Guards in the contract's order: Funded, an existing deadline, not yet
\* reached, the new one strictly later, and a single-releaser escrow
\* (threshold 1). The payer and the single releaser must both authorize; the
\* model has no signature variable, so that authorization is the stored roles.
ExtendRefundAfter(newDeadline) ==
  /\ state = "Funded"
  /\ refundAfter # NoDeadline
  /\ ledgerTime < refundAfter
  /\ newDeadline > refundAfter
  /\ newDeadline \in 0..MaxTime
  /\ threshold = 1
  /\ refundAfter' = newDeadline
  /\ UNCHANGED <<state, ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

\* rotate_releaser (contracts/escrow/src/releasers.rs): single-releaser
\* escrows only. The caller must be the current releaser and the payer must
\* also consent (stored payer, as above). The replacement must differ from the
\* current releaser and from the stored payee (`data.payee`, which
\* transfer_payee may have changed). It is NOT compared with the other split
\* recipients in `payeeSet`. The contract address is outside `Actors`.
RotateReleaser(caller, newReleaser) ==
  /\ state = "Funded"
  /\ threshold = 1
  /\ caller \in releaserSet
  /\ newReleaser \in Actors
  /\ newReleaser \notin releaserSet
  /\ newReleaser # payeeVar
  /\ releaserSet' = {newReleaser}
  /\ UNCHANGED <<state, ledgerTime, amount, payerVar, payeeVar, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

\* rotate_releaser_with_approvals: replaces one member of the set. At least
\* `threshold` distinct current members approve (the outgoing member's
\* approval counts), the payer consents, `old` is a member, and `new` is not
\* a member and not the stored payee. Set size and threshold are unchanged.
RotateReleaserWithApprovals(approvers, oldReleaser, newReleaser) ==
  /\ state = "Funded"
  /\ approvers \subseteq releaserSet
  /\ Cardinality(approvers) >= threshold
  /\ oldReleaser \in releaserSet
  /\ newReleaser \in Actors
  /\ newReleaser \notin releaserSet
  /\ newReleaser # payeeVar
  /\ releaserSet' = (releaserSet \ {oldReleaser}) \union {newReleaser}
  /\ UNCHANGED <<state, ledgerTime, amount, payerVar, payeeVar, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

ReleaseEnabled ==
  /\ state = "Funded"
  /\ threshold = 1
  /\ (releaseNotBefore = NoDeadline \/ ledgerTime >= releaseNotBefore)
  /\ (requiresAcceptance => accepted)

CancelEnabled ==
  /\ state = "Funded"
  /\ requiresAcceptance
  /\ ~accepted

MutualExclusion ==
  ~(CancelEnabled /\ ReleaseEnabled)

TimeoutEnabled ==
  /\ state = "Funded"
  /\ refundAfter # NoDeadline
  /\ ledgerTime >= refundAfter

\* When the deadline has been reached the releaser may still release (ADR 0004:
\* the timeout adds a refund path, it never removes the releaser's right), so
\* ReleaseEnabled and TimeoutEnabled are both true in the same ledger. Either
\* one wins; exactly one settles and pays only its own destination (a split
\* settle pays the payee and refund_to). (Before
\* deadlines were reachable in the model this was stated as
\* ~(ReleaseEnabled /\ TimeoutEnabled), which only held vacuously.)
SameLedgerRace ==
  [][ (ReleaseEnabled /\ TimeoutEnabled /\ state' # "Funded")
      => \/ (state' = "Released" /\ paidTo' = payeeSet)
         \/ (state' = "Released" /\ settledSplit' /\ paidTo' \subseteq {payeeVar, refundToVar})
         \/ (state' = "Refunded" /\ paidTo' = {refundToVar}) ]_vars

Next ==
  CreateEscrow
  \/ (\E caller \in Actors : ReleaseEscrow(caller))
  \/ (\E caller \in Actors : RefundEscrow(caller))
  \/ (\E caller \in Actors : PayeeRefund(caller))
  \/ (\E caller \in Actors : TimeoutRefund(caller))
  \/ (\E approvers \in SUBSET Actors : ReleaseWithApprovals(approvers))
  \/ (\E approvers \in SUBSET Actors : RefundWithApprovals(approvers))
  \/ (\E caller \in Actors : CancelEscrow(caller))
  \/ (\E caller \in Actors : AcceptEscrow(caller))
  \/ (\E newPayee \in Actors : TransferPayee(payeeVar, newPayee))
  \/ (\E newDeadline \in 0..MaxTime : ExtendRefundAfter(newDeadline))
  \/ (\E caller \in Actors, newReleaser \in Actors : RotateReleaser(caller, newReleaser))
  \/ (\E approvers \in SUBSET Actors, oldReleaser \in Actors, newReleaser \in Actors :
        RotateReleaserWithApprovals(approvers, oldReleaser, newReleaser))
  \/ (\E caller \in Actors, delta \in 1..MaxAmount : TopUp(caller, delta))
  \/ (\E caller \in Actors, payeeAmount \in 0..MaxAmount : Settle(caller, payeeAmount))
  \/ AdvanceLedger

NoDoubleSettlement ==
  /\ state \in StatusSet
  /\ (settledSplit => state = "Released")

\* Everything ever funded (creation plus top-ups) is either still held
\* while Funded or has been paid out to the payee side and the refund side.
HeldAmount == IF state = "Funded" THEN amount ELSE 0

FundConservation ==
  /\ amount >= 0
  /\ amount <= MaxAmount
  /\ totalFunded = paidPayee + paidRefund + HeldAmount
  /\ (state = "Funded" => amount = totalFunded)
  /\ (state = "None" => totalFunded = 0)

PayoutDestinationSafety ==
  /\ (state = "Released" => paidTo \subseteq payeeSet \union {payeeVar, refundToVar})
  /\ (state \in {"Refunded", "Cancelled"} => paidTo = {refundToVar})
  /\ (state \in {"None", "Funded"} => paidTo = {})
  /\ (settledSplit => paidTo \subseteq {payeeVar, refundToVar})
  /\ (settledSplit /\ paidPayee > 0 => payeeVar \in paidTo)
  /\ (settledSplit /\ paidRefund > 0 => refundToVar \in paidTo)

LedgerMonotonic ==
  /\ ledgerTime >= 0

TerminalStateConsistency ==
  /\ state \in StatusSet
  /\ (state = "Released" => amount > 0)
  /\ (state = "Refunded" => amount > 0)
  /\ (state = "Cancelled" => amount > 0)

CurrentPayeeConservation ==
  /\ payeeVar \in Actors

\* The refund deadline never decreases (and, once set, never disappears):
\* extend_refund_after only moves it later. NoDeadline is -1, so setting a
\* deadline at creation is the only step that may start from it.
RefundDeadlineMonotonic ==
  [][ (state # "None") => refundAfter' >= refundAfter ]_vars

\* An open timeout refund cannot be taken away: once the deadline is reached,
\* the escrow stays refundable by anyone until it settles. In particular
\* extend_refund_after cannot revive the deadline after it has passed.
TimeoutStaysEnabled ==
  [][ TimeoutEnabled => (TimeoutEnabled' \/ state' # "Funded") ]_vars

\* Rotation swaps exactly one releaser: set size and threshold are unchanged.
ReleaserRotationPreservesShape ==
  [][ (state # "None" /\ releaserSet' # releaserSet)
      => (Cardinality(releaserSet') = Cardinality(releaserSet) /\ threshold' = threshold) ]_vars

\* A funded escrow always has a releaser set that can reach its threshold.
ReleaserSetValid ==
  state # "None" => (releaserSet # {} /\ threshold >= 1 /\ threshold <= Cardinality(releaserSet))

Spec == Init /\ [][Next]_vars

====
