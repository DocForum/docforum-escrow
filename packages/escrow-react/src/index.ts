// @docforum/escrow-react — framework glue only: hooks, cache keys and types.
// No UI components, no styling, no contract logic.
export {
  EscrowProvider,
  useEscrowContext,
  DEFAULT_POLL_INTERVAL_MS,
  type EscrowProviderProps,
  type EscrowClientContextValue,
} from "./context.js";
export {
  useEscrow,
  useEscrows,
  MAX_ESCROWS_BATCH_SIZE,
  type UseEscrowOptions,
  type UseEscrowsOptions,
  type UseEscrowsResult,
} from "./useEscrow.js";
export {
  useEscrowActions,
  type CreateEscrowActionParams,
  type CreateQuorumEscrowActionParams,
  type EscrowActionResult,
  type ExtendRefundAfterActionOptions,
} from "./useEscrowActions.js";
export {
  useEscrowTimeline,
  type EscrowTimeline,
  type UseEscrowTimelineOptions,
} from "./useEscrowTimeline.js";
export {
  usePooledEscrow,
  useContribution,
  pooledEscrowPhase,
  type PooledEscrowSnapshot,
  type UsePooledEscrowOptions,
  type UsePooledEscrowResult,
  type UseContributionOptions,
} from "./pooled.js";
export {
  useEscrowEvents,
  DEFAULT_MAX_EVENTS,
  type EscrowEventsState,
  type UseEscrowEventsOptions,
} from "./useEscrowEvents.js";
export {
  useSettlementCheck,
  type UseSettlementCheckOptions,
} from "./useSettlementCheck.js";
export {
  useSchedule,
  isScheduleFinished,
  type ScheduleSnapshot,
  type UseScheduleOptions,
  type UseScheduleResult,
} from "./useSchedule.js";
export {
  useScheduleActions,
  type ApproveScheduleAllowanceActionParams,
  type CreateScheduleActionParams,
} from "./useScheduleActions.js";
export { useVesting, type UseVestingOptions } from "./useVesting.js";
export { escrowKeys } from "./queryKeys.js";
export {
  asError,
  isEscrowPreconditionError,
  isEventCursorExpiredError,
  isNotFoundError,
  isNotFoundOrNotFundedError,
  isTerminalStatus,
  isUserRejection,
  scheduleErrorCode,
} from "./errors.js";
export type {
  ApproveScheduleAllowanceParams,
  CancelScheduleParams,
  CreateScheduleParams,
  CreateScheduleResult,
  FundNextResult,
  RecurringSchedule,
  SchedulePreconditionCode,
  ScheduleState,
  ContributionRecord,
  CreateEscrowParams,
  CreateQuorumEscrowParams,
  CreateResult,
  Escrow,
  EscrowClientLike,
  EscrowEvent,
  EscrowEventType,
  EscrowPreconditionCode,
  EscrowPreconditionErrorInfo,
  EscrowSigner,
  EscrowStatus,
  PooledEscrow,
  PooledEscrowPhase,
  PreparedLifecycleCall,
  ReleaseOrRefundParams,
  SettlementApprovalsParams,
  SettlementCheck,
  TxResult,
  VestingInfo,
  VestingSchedule,
  WithdrawParams,
  WithdrawResult,
} from "./types.js";
