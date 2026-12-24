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
  MaxThreshold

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
  /\ releaserSet' = {Releaser}
  /\ threshold' = 1
  /\ refundToVar' = RefundTo
  /\ requiresAcceptance' = FALSE
  /\ accepted' = FALSE
  /\ refundAfter' = NoDeadline
  /\ releaseNotBefore' = NoDeadline
  /\ state' = "Funded"
  /\ ledgerTime' = ledgerTime
  /\ UNCHANGED <<ledgerTime, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted>>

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

SameLedgerRace ==
  /\ (state = "Funded" /\ refundAfter # NoDeadline /\ ledgerTime >= refundAfter) => ~(ReleaseEnabled /\ TimeoutEnabled)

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

Spec == Init /\ [][Next]_<<state, ledgerTime, amount, payerVar, payeeVar, releaserSet, threshold, refundAfter, releaseNotBefore, refundToVar, requiresAcceptance, accepted, payeeSet, paidTo, totalFunded, paidPayee, paidRefund, settledSplit>>

====
