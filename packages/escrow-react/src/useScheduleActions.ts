import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEscrowContext } from "./context.js";
import { isUserRejection, scheduleErrorCode } from "./errors.js";
import { escrowKeys } from "./queryKeys.js";
import type {
  ApproveScheduleAllowanceParams,
  CreateScheduleParams,
  CreateScheduleResult,
  EscrowSigner,
  FundNextResult,
  TxResult,
} from "./types.js";
import type { EscrowActionResult } from "./useEscrowActions.js";

export type CreateScheduleActionParams = Omit<CreateScheduleParams, "payer">;
export type ApproveScheduleAllowanceActionParams = Omit<ApproveScheduleAllowanceParams, "payer">;

type ScheduleAction =
  | { kind: "createSchedule"; params: CreateScheduleActionParams }
  | { kind: "approveScheduleAllowance"; params: ApproveScheduleAllowanceActionParams }
  | { kind: "fundNext"; scheduleId: bigint }
  | { kind: "cancelSchedule"; scheduleId: bigint };

const METHOD = { fundNext: "fund_next", cancelSchedule: "cancel_schedule" } as const;

/**
 * Wallet-backed actions for recurring schedules.
 *
 * - `createSchedule(params)`: the payer (the hook signer) creates a schedule.
 * - `approveScheduleAllowance(params)`: the payer's SEP-41 `approve` for the
 *   escrow contract. It is its own action, not part of `createSchedule`, so a
 *   UI can show it as a separate step; it changes no schedule state.
 * - `fundNext(scheduleId)`: funds the next due period. It is permissionless
 *   (the payer's allowance authorizes the transfer), so the hook signer only
 *   pays the fee, which makes it the keeper action.
 * - `cancelSchedule(scheduleId)`: the payer (the hook signer) cancels.
 *
 * A user rejecting the wallet prompt resolves as `{ status: "rejected" }`. The
 * contract refusing `fund_next` or `cancel_schedule` for a schedule reason
 * (`ScheduleTooEarly`, `ScheduleComplete`, `ScheduleCancelled`) resolves as
 * `{ status: "precondition", error }` with that `code`, so a keeper UI can
 * branch on it without catching exceptions. Any other failure rejects.
 *
 * On success the matching schedule query is invalidated (`fundNext` also
 * refreshes escrow queries, since it creates a period escrow), so a status
 * view updates without manual wiring.
 *
 * ```tsx
 * const { fundNext, cancelSchedule } = useScheduleActions(signer);
 * const result = await fundNext(scheduleId);
 * if (result.status === "precondition" && result.error.code === "ScheduleTooEarly") { ... }
 * ```
 */
export function useScheduleActions(signer?: EscrowSigner) {
  const { client, clientKey } = useEscrowContext();
  const queryClient = useQueryClient();

  const requireSigner = (): EscrowSigner => {
    if (!signer) {
      throw new Error("useScheduleActions needs a signer (pass one to the hook before calling an action).");
    }
    return signer;
  };

  const mutation = useMutation<
    EscrowActionResult<CreateScheduleResult | FundNextResult | TxResult>,
    Error,
    ScheduleAction
  >({
    mutationFn: async (action) => {
      try {
        const activeSigner = requireSigner();
        switch (action.kind) {
          case "createSchedule":
            return { status: "success", data: await client.createSchedule({ ...action.params, payer: activeSigner }) };
          case "approveScheduleAllowance":
            return {
              status: "success",
              data: await client.approveScheduleAllowance({ ...action.params, payer: activeSigner }),
            };
          case "fundNext":
            return { status: "success", data: await client.fundNext(action.scheduleId, { source: activeSigner }) };
          case "cancelSchedule":
            return {
              status: "success",
              data: await client.cancelSchedule({ scheduleId: action.scheduleId, payer: activeSigner }),
            };
        }
      } catch (error) {
        if (isUserRejection(error)) return { status: "rejected" };
        const code = scheduleErrorCode(error);
        if (code && (action.kind === "fundNext" || action.kind === "cancelSchedule")) {
          return {
            status: "precondition",
            error: {
              name: "EscrowPreconditionError",
              code,
              method: METHOD[action.kind],
              message: error instanceof Error ? error.message : String(error),
            },
          };
        }
        throw error;
      }
    },
    onSuccess: async (result, action) => {
      if (result.status !== "success") return;
      switch (action.kind) {
        case "createSchedule":
          await queryClient.invalidateQueries({ queryKey: escrowKeys.schedules(clientKey) });
          return;
        case "approveScheduleAllowance":
          return; // a token call: no schedule or escrow state changed
        case "fundNext":
          // The period escrow now exists, and the schedule's progress moved.
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: escrowKeys.schedule(clientKey, action.scheduleId) }),
            queryClient.invalidateQueries({ queryKey: escrowKeys.all(clientKey) }),
          ]);
          return;
        case "cancelSchedule":
          await queryClient.invalidateQueries({ queryKey: escrowKeys.schedule(clientKey, action.scheduleId) });
          return;
      }
    },
  });

  const createSchedule = (params: CreateScheduleActionParams) =>
    mutation.mutateAsync({ kind: "createSchedule", params }) as Promise<EscrowActionResult<CreateScheduleResult>>;

  const approveScheduleAllowance = (params: ApproveScheduleAllowanceActionParams) =>
    mutation.mutateAsync({ kind: "approveScheduleAllowance", params }) as Promise<EscrowActionResult<TxResult>>;

  const fundNext = (scheduleId: bigint) =>
    mutation.mutateAsync({ kind: "fundNext", scheduleId }) as Promise<EscrowActionResult<FundNextResult>>;

  const cancelSchedule = (scheduleId: bigint) =>
    mutation.mutateAsync({ kind: "cancelSchedule", scheduleId }) as Promise<EscrowActionResult<TxResult>>;

  return { ...mutation, createSchedule, approveScheduleAllowance, fundNext, cancelSchedule };
}
