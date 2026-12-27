import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEscrowContext } from "./context.js";
import {
  isEscrowPreconditionError,
  isNothingToWithdrawError,
  isUserRejection,
  preconditionFailure,
} from "./errors.js";
import { escrowKeys } from "./queryKeys.js";
import type {
  CreateEscrowParams,
  CreateQuorumEscrowParams,
  CreateResult,
  EscrowPreconditionErrorInfo,
  EscrowSigner,
  PreparedLifecycleCall,
  TxResult,
  WithdrawResult,
} from "./types.js";

export type CreateEscrowActionParams = Omit<CreateEscrowParams, "payer">;
export type CreateQuorumEscrowActionParams = Omit<CreateQuorumEscrowParams, "payer">;

/** Options for preparing an `extend_refund_after` call that another party signs. */
export interface ExtendRefundAfterActionOptions {
  /** Escrow payer address. Defaults to the hook signer's address. */
  payer?: string;
  /** Escrow's single releaser address. Defaults to `payer` (one signer holds both roles). */
  releaser?: string;
  /** Address that will submit the prepared call. Defaults to the payer. */
  source?: string;
  /** How long collected auth entries stay valid, in ledgers. */
  ttlLedgers?: number;
}

type EscrowAction =
  | { kind: "createEscrow"; params: CreateEscrowActionParams }
  | { kind: "createQuorumEscrow"; params: CreateQuorumEscrowActionParams }
  | { kind: "release"; escrowId: bigint }
  | { kind: "refund"; escrowId: bigint }
  | { kind: "releaseWithApprovals"; escrowId: bigint; approvers: EscrowSigner[] }
  | { kind: "refundWithApprovals"; escrowId: bigint; approvers: EscrowSigner[] }
  | { kind: "accept"; escrowId: bigint }
  | { kind: "cancel"; escrowId: bigint }
  | { kind: "topUp"; escrowId: bigint; amount: bigint }
  | { kind: "contribute"; escrowId: bigint; amount: bigint }
  | { kind: "claimRefund"; escrowId: bigint }
  | { kind: "transferPayee"; escrowId: bigint; newPayee: string }
  | { kind: "extendRefundAfter"; escrowId: bigint; newDeadline: bigint }
  | {
      kind: "prepareExtendRefundAfter";
      escrowId: bigint;
      payer: string;
      releaser: string;
      newDeadline: bigint;
      source?: string;
      ttlLedgers?: number;
    }
  | { kind: "signExtendRefundAfter"; prepared: PreparedLifecycleCall }
  | { kind: "submitExtendRefundAfter"; prepared: PreparedLifecycleCall; escrowId?: bigint }
  | { kind: "withdraw"; escrowId: bigint };

/**
 * A user rejection is a normal outcome: it resolves, it doesn't reject.
 * Every other failure rejects (and shows up as `error` on the mutation),
 * except a client-side `EscrowPreconditionError`, which resolves as a typed
 * `{ status: "precondition" }` failure so callers can branch on its `code`
 * (for example `AlreadyAccepted`, `InvalidNewPayee` or
 * `InvalidRefundExtension`) without catching exceptions.
 */
export type EscrowActionResult<T> =
  | { status: "success"; data: T }
  | { status: "rejected" }
  | { status: "precondition"; error: EscrowPreconditionErrorInfo };

function signerAddress(signer: EscrowSigner): string {
  if (typeof signer === "object" && signer !== null && "address" in signer) {
    const address = (signer as { address?: unknown }).address;
    if (typeof address === "string") return address;
  }
  return (signer as { publicKey: () => string }).publicKey();
}

/**
 * Wallet-backed actions for the escrow contract.
 *
 * The hook signs with `signer` and invalidates the matching query after a
 * successful call, so a countdown/status view refreshes without manual
 * wiring. A user rejecting the wallet prompt resolves as
 * `{ status: "rejected" }`, and a client-side precondition refusal resolves
 * as `{ status: "precondition" }`.
 *
 * `extendRefundAfter` signs both roles with the hook signer. When the payer
 * and releaser are different parties, use `prepareExtendRefundAfter`, pass
 * the returned prepared call to `signExtendRefundAfter` for the second
 * signature, then return it to `submitExtendRefundAfter`. The prepared call
 * is portable JSON; the hook keeps no second-party signature in React state.
 *
 * ```tsx
 * const { release, transferPayee, extendRefundAfter } = useEscrowActions(signer);
 * const result = await transferPayee(escrowId, newPayee);
 * ```
 */
export function useEscrowActions(signer?: EscrowSigner) {
  const { client, clientKey } = useEscrowContext();
  const queryClient = useQueryClient();

  const requireSigner = (): EscrowSigner => {
    if (!signer) {
      throw new Error("useEscrowActions needs a signer (pass one to the hook before settling an escrow).");
    }
    return signer;
  };

  const mutation = useMutation<
    EscrowActionResult<CreateResult | TxResult | PreparedLifecycleCall | WithdrawResult>,
    Error,
    EscrowAction
  >({
    mutationFn: async (action) => {
      try {
        const activeSigner = requireSigner();
        switch (action.kind) {
          case "createEscrow":
            return { status: "success", data: await client.createEscrow({ ...action.params, payer: activeSigner }) };
          case "createQuorumEscrow":
            return { status: "success", data: await client.createQuorumEscrow({ ...action.params, payer: activeSigner }) };
          case "release":
            return { status: "success", data: await client.release({ escrowId: action.escrowId, caller: activeSigner }) };
          case "refund":
            return { status: "success", data: await client.refund({ escrowId: action.escrowId, caller: activeSigner }) };
          case "releaseWithApprovals":
            return {
              status: "success",
              data: await client.releaseWithApprovals({ escrowId: action.escrowId, approvers: action.approvers }),
            };
          case "refundWithApprovals":
            return {
              status: "success",
              data: await client.refundWithApprovals({ escrowId: action.escrowId, approvers: action.approvers }),
            };
          case "accept":
            return {
              status: "success",
              data: await client.accept({ escrowId: action.escrowId, payee: activeSigner }),
            };
          case "cancel":
            return {
              status: "success",
              data: await client.cancel({ escrowId: action.escrowId, payer: activeSigner }),
            };
          case "topUp":
            return {
              status: "success",
              data: await client.topUp({
                escrowId: action.escrowId,
                payer: activeSigner,
                amount: action.amount,
              }),
            };
          case "contribute":
            return {
              status: "success",
              data: await client.contribute({
                escrowId: action.escrowId,
                payer: activeSigner,
                amount: action.amount,
              }),
            };
          case "claimRefund":
            return {
              status: "success",
              data: await client.claimRefund({
                escrowId: action.escrowId,
                contributor: activeSigner,
              }),
            };
          case "transferPayee":
            return {
              status: "success",
              data: await client.transferPayee({
                escrowId: action.escrowId,
                currentPayee: activeSigner,
                newPayee: action.newPayee,
              }),
            };
          case "extendRefundAfter":
            return {
              status: "success",
              data: await client.extendRefundAfter({
                escrowId: action.escrowId,
                newDeadline: action.newDeadline,
                payer: activeSigner,
                releaser: activeSigner,
              }),
            };
          case "prepareExtendRefundAfter":
            return {
              status: "success",
              data: await client.prepareLifecycleCall({
                call: {
                  method: "extend_refund_after",
                  escrowId: action.escrowId,
                  payer: action.payer,
                  releaser: action.releaser,
                  newDeadline: action.newDeadline,
                },
                ...(action.source !== undefined ? { source: action.source } : {}),
                ...(action.ttlLedgers !== undefined ? { ttlLedgers: action.ttlLedgers } : {}),
              }),
            };
          case "signExtendRefundAfter":
            return {
              status: "success",
              data: await client.signLifecycleCall(action.prepared, activeSigner),
            };
          case "submitExtendRefundAfter":
            return {
              status: "success",
              data: await client.submitLifecycleCall(action.prepared, activeSigner, "extend_refund_after"),
            };
          case "withdraw":
            return {
              status: "success",
              data: await client.withdraw({
                escrowId: action.escrowId,
                payee: activeSigner,
              }),
            };
        }
      } catch (error) {
        if (isUserRejection(error)) return { status: "rejected" };
        if (isEscrowPreconditionError(error)) {
          return { status: "precondition", error: preconditionFailure(error) };
        }
        if (action.kind === "withdraw" && isNothingToWithdrawError(error)) {
          return {
            status: "precondition",
            error: {
              name: "EscrowPreconditionError",
              code: "NothingToWithdraw",
              method: "withdraw",
              message: error instanceof Error ? error.message : "Nothing to withdraw",
            },
          };
        }
        throw error;
      }
    },
    onSuccess: async (result, action) => {
      if (result.status !== "success") return;
      if (action.kind === "createEscrow" || action.kind === "createQuorumEscrow") {
        await queryClient.invalidateQueries({ queryKey: escrowKeys.all(clientKey) });
        return;
      }
      // Preparing or signing a lifecycle call changes no on-chain state.
      if (action.kind === "prepareExtendRefundAfter" || action.kind === "signExtendRefundAfter") return;
      if (action.kind === "submitExtendRefundAfter") {
        if (action.escrowId === undefined) {
          await queryClient.invalidateQueries({ queryKey: escrowKeys.all(clientKey) });
        } else {
          await queryClient.invalidateQueries({ queryKey: escrowKeys.detail(clientKey, action.escrowId) });
        }
        return;
      }
      // Every per-escrow key (`pooled`, `contribution(s)`) nests under
      // `detail`, and React Query invalidates by key prefix — so this one
      // call refreshes the settlement view and both pooled queries after a
      // contribute/claim as well.
      await queryClient.invalidateQueries({ queryKey: escrowKeys.detail(clientKey, action.escrowId) });
    },
  });

  const createEscrow = (params: CreateEscrowActionParams) =>
    mutation.mutateAsync({ kind: "createEscrow", params }) as Promise<EscrowActionResult<CreateResult>>;

  const createQuorumEscrow = (params: CreateQuorumEscrowActionParams) =>
    mutation.mutateAsync({ kind: "createQuorumEscrow", params }) as Promise<EscrowActionResult<CreateResult>>;

  const release = (escrowId: bigint) =>
    mutation.mutateAsync({ kind: "release", escrowId }) as Promise<EscrowActionResult<TxResult>>;

  const refund = (escrowId: bigint) =>
    mutation.mutateAsync({ kind: "refund", escrowId }) as Promise<EscrowActionResult<TxResult>>;

  const releaseWithApprovals = (escrowId: bigint, approvers?: EscrowSigner[]) =>
    mutation.mutateAsync({
      kind: "releaseWithApprovals",
      escrowId,
      approvers: approvers ?? [requireSigner()],
    }) as Promise<EscrowActionResult<TxResult>>;

  const refundWithApprovals = (escrowId: bigint, approvers?: EscrowSigner[]) =>
    mutation.mutateAsync({
      kind: "refundWithApprovals",
      escrowId,
      approvers: approvers ?? [requireSigner()],
    }) as Promise<EscrowActionResult<TxResult>>;

  const accept = (escrowId: bigint) =>
    mutation.mutateAsync({ kind: "accept", escrowId }) as Promise<EscrowActionResult<TxResult>>;

  const cancel = (escrowId: bigint) =>
    mutation.mutateAsync({ kind: "cancel", escrowId }) as Promise<EscrowActionResult<TxResult>>;

  const topUp = (escrowId: bigint, amount: bigint) =>
    mutation.mutateAsync({ kind: "topUp", escrowId, amount }) as Promise<EscrowActionResult<TxResult>>;

  const contribute = (escrowId: bigint, amount: bigint) =>
    mutation.mutateAsync({ kind: "contribute", escrowId, amount }) as Promise<EscrowActionResult<TxResult>>;

  const claimRefund = (escrowId: bigint) =>
    mutation.mutateAsync({ kind: "claimRefund", escrowId }) as Promise<EscrowActionResult<TxResult>>;

  const transferPayee = (escrowId: bigint, newPayee: string) =>
    mutation.mutateAsync({ kind: "transferPayee", escrowId, newPayee }) as Promise<EscrowActionResult<TxResult>>;

  const extendRefundAfter = (escrowId: bigint, newDeadline: bigint) =>
    mutation.mutateAsync({ kind: "extendRefundAfter", escrowId, newDeadline }) as Promise<
      EscrowActionResult<TxResult>
    >;

  const prepareExtendRefundAfter = (
    escrowId: bigint,
    newDeadline: bigint,
    options: ExtendRefundAfterActionOptions = {},
  ) => {
    const activeSigner = requireSigner();
    const payer = options.payer ?? signerAddress(activeSigner);
    const releaser = options.releaser ?? payer;
    return mutation.mutateAsync({
      kind: "prepareExtendRefundAfter",
      escrowId,
      payer,
      releaser,
      newDeadline,
      ...(options.source !== undefined ? { source: options.source } : {}),
      ...(options.ttlLedgers !== undefined ? { ttlLedgers: options.ttlLedgers } : {}),
    }) as Promise<EscrowActionResult<PreparedLifecycleCall>>;
  };

  const signExtendRefundAfter = (prepared: PreparedLifecycleCall) =>
    mutation.mutateAsync({ kind: "signExtendRefundAfter", prepared }) as Promise<
      EscrowActionResult<PreparedLifecycleCall>
    >;

  const submitExtendRefundAfter = (prepared: PreparedLifecycleCall, escrowId?: bigint) =>
    mutation.mutateAsync({
      kind: "submitExtendRefundAfter",
      prepared,
      ...(escrowId !== undefined ? { escrowId } : {}),
    }) as Promise<EscrowActionResult<TxResult>>;

  const withdraw = (escrowId: bigint) =>
    mutation.mutateAsync({ kind: "withdraw", escrowId }) as Promise<EscrowActionResult<WithdrawResult>>;

  return {
    ...mutation,
    createEscrow,
    createQuorumEscrow,
    release,
    refund,
    releaseWithApprovals,
    refundWithApprovals,
    accept,
    cancel,
    topUp,
    contribute,
    claimRefund,
    transferPayee,
    extendRefundAfter,
    prepareExtendRefundAfter,
    signExtendRefundAfter,
    submitExtendRefundAfter,
    withdraw,
  };
}
