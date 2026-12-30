// @docforum/escrow-sdk — ergonomic wrapper around the generated Soroban
// contract client (src/generated/contract-client.ts). Consumers (e.g.
// docforum-core's `payments` module — see its ARCHITECTURE.md ADR 0002)
// should import from here, not from src/generated/ directly.
//
// No PHI, no healthcare concepts here (hard rule 1) — types stay generic
// (payer/payee/amount, not e.g. "patient"). Defaults are testnet-only
// (hard rule 4); passing a mainnet networkPassphrase/rpcUrl is on the
// caller, not encouraged by any default here.
import {
  Address,
  BASE_FEE,
  FeeBumpTransaction,
  Keypair,
  Operation,
  Networks,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Api, Server as RpcServer } from "@stellar/stellar-sdk/rpc";
import { AssembledTransaction, type Result, type SentTransaction } from "@stellar/stellar-sdk/contract";
import {
  Client as EscrowContractClient,
  type EscrowData as GeneratedEscrowData,
  type EscrowStatus as GeneratedEscrowStatus,
  type PooledData as GeneratedPooledData,
  type RecurringSchedule as GeneratedRecurringSchedule,
  type Contribution as GeneratedContribution,
  type VestingInfo as GeneratedVestingInfo,
} from "./generated/contract-client.js";
import { decodeEscrowDataFromScVal, escrowLedgerKey } from "./escrow-data.js";
import {
  beginPhase,
  isInstrumentationEnabled,
  tracePhase,
  type EscrowSpanAttributes,
  type InstrumentationOptions,
} from "./instrumentation.js";
import type { FactoryClient as FactoryClientType } from "./factory.js";
import { contractSigner, signerAddress, type EscrowSigner } from "./signers/types.js";
import { AuthorizationExpiredError, ContractError, NetworkMismatchError, NotFoundError, NotFundedError, UniqueEscrowMismatchError, WaitTimeoutError, toEscrowError } from "./errors.js";
import { getTokenInfo as readTokenInfo, rpcTokenInfoSource, type TokenInfo } from "./amounts.js";
import {
  PreparedTransactionExpiredError,
  SignedTransactionMismatchError,
  StaleSequenceError,
  UnsignedTransactionError,
  authSignersOf,
  ledgerBoundsMax,
  mergeSignatures as mergeSignedTransactions,
  setLedgerBounds,
  signAuthEntriesInEnvelope,
  transactionHash,
  type PreparedTransaction,
} from "./prepare.js";

export {
  PreparedTransactionExpiredError,
  SignedTransactionMismatchError,
  StaleSequenceError,
  UnsignedTransactionError,
  type PreparedTransaction,
} from "./prepare.js";

export { Keypair };
export {
  getTokenInfo,
  parseAmount,
  parseAmountLocale,
  formatAmount,
  formatAmountLocale,
  normaliseAmount,
  clearTokenInfoCache,
  rpcTokenInfoSource,
  AmountError,
  InvalidAmountError,
  MAX_TOKEN_DECIMALS,
  type TokenInfo,
  type TokenInfoSource,
  type TokenInfoSourceOptions,
  type FormatAmountLocaleOptions,
  type ParseAmountLocaleOptions,
} from "./amounts.js";
export {
  KeypairSigner,
  RemoteSigner,
  SignerError,
  signerAddress,
  type EscrowSigner,
  type RemoteSignerOptions,
  type Signer,
  type SignerOptions,
} from "./signers/types.js";
export {
  AllowanceExhaustedError,
  AuthorizationExpiredError,
  BalanceMismatchError,
  ContractError,
  DuplicateConditionRefError,
  EscrowError,
  InvalidAmountContractError,
  InvalidRefundAfterError,
  InvalidReleaseDeadlineError,
  InvalidScheduleError,
  NetworkMismatchError,
  NotFoundError,
  NotFundedError,
  PausedError,
  RequestTimeoutError,
  ScheduleCancelledError,
  ScheduleCompleteError,
  ScheduleTooEarlyError,
  SimulationFailure,
  SubmissionFailure,
  TransactionFailedError,
  TransactionPendingError,
  TryAgainLaterExhaustedError,
  UnauthorizedError,
  UniqueEscrowMismatchError,
  WaitTimeoutError,
  contractErrorName,
  toEscrowError,
} from "./errors.js";
export {
  otelMeter,
  otelTracer,
  spanName,
  PHASE_DURATION_METRIC,
  PHASE_ERRORS_METRIC,
  type EscrowCounter,
  type EscrowHistogram,
  type EscrowInstrumentationEvent,
  type EscrowInstrumentationEventOrRpcEvent,
  type EscrowInstrumentationEventName,
  type EscrowMeter,
  type EscrowMetricAttributes,
  type EscrowSpan,
  type EscrowSpanAttributes,
  type EscrowSpanName,
  type EscrowTracer,
  type InstrumentationOptions,
  type RpcInstrumentationEvent,
} from "./instrumentation.js";
export { EscrowIndexerClient } from "./indexer-client.js";
export type { EscrowEventPage, EscrowIndexerClientConfig, EscrowPage, IndexedEscrow, IndexedEscrowEvent } from "./indexer-client.js";
export { FactoryClient, predictInstanceAddress } from "./factory.js";
export {
  KNOWN_DEPLOYMENTS,
  UnknownDeploymentError,
  knownContractId,
  knownNetworkConfig,
  latestDeployment,
  parseDeployments,
  type DeploymentRecord,
  type DeploymentVerificationCase,
  type DeploymentsDocument,
} from "./deployments.js";
export type { FactoryClientConfig, DeployInstanceParams, DeployInstanceResult, FactoryInstance } from "./factory.js";
export {
  ReleaserAccountClient,
  ManagementPayload,
  signManagement,
  buildSettleSignatures,
} from "./releaser-account.js";
export type {
  PublicKey,
  Signature,
  ReleaserAccountAction,
  SignerSignature,
  ReleaserAccountClientConfig,
} from "./releaser-account.js";

// Multisig releaser account helpers (T1 mitigation). Client-side only: they
// build classic `setOptions` transactions for the releaser account itself and
// never touch the escrow contract.
export {
  buildMultisigSetup,
  dryRunMultisigSetup,
  printMultisigDryRun,
  readOnChainMultisig,
  resolveMultisigPolicy,
  validateMultisigPolicy,
  verifyMultisig,
  MultisigLockOutError,
  MultisigValidationError,
  MAX_WEIGHT,
  MIN_WEIGHT,
  TESTNET_PASSPHRASE,
} from "./multisig.js";
export type {
  BuildMultisigSetupOptions,
  HorizonServerLike,
  MultisigDryRun,
  MultisigOnState,
  MultisigPolicy,
  MultisigSetupResult,
  MultisigSigner,
  MultisigVerificationResult,
  ResolvedMultisigPolicy,
  VerifyMultisigOptions,
} from "./multisig.js";

// Public types, constants and errors live in topical modules (one per
// feature); index.ts re-exports them all and keeps the EscrowClient class.
export * from "./archived-entries.js";
export * from "./attestation.js";
export * from "./batch.js";
export * from "./channel-accounts.js";
export * from "./client-config.js";
export * from "./contract-version.js";
export * from "./escrow-types.js";
export * from "./events.js";
export * from "./event-snapshot.js";
export * from "./fees.js";
export * from "./ledger-time.js";
export * from "./lifecycle.js";
export * from "./milestones.js";
export * from "./networks.js";
export * from "./pooled.js";
export * from "./preflight.js";
export * from "./prepare-submit.js";
export * from "./recurring.js";
export * from "./relayed-auth.js";
export * from "./rotation.js";
export * from "./rpc-providers.js";
export * from "./solvency.js";
export * from "./vesting.js";

import { type ArchivedEntryBehavior, ArchivedEntryError } from "./archived-entries.js";
import { type BatchCreateItem, type BatchItemResult, type BatchOptions, BatchPartialFailureError, type BatchSettleOperation, MAX_BATCH_SIZE, MAX_SETTLE_OPS } from "./batch.js";
import { type EscrowClientConfig } from "./client-config.js";
import { UnsupportedContractVersionError, isSupportedContractVersion } from "./contract-version.js";
import { type CancelParams, type CreatedEscrow, type CreateEscrowParams, type CreateQuorumEscrowParams, type Escrow, type EscrowStatus, type ExtendRefundAfterParams, type GetRecentEscrowsOptions, MAX_CONDITION_REF_LENGTH, MAX_FEE_BPS, MAX_RELEASERS, type RecentEscrow, type ReleaseOrRefundParams, type SettlementApprovalsParams, TERMINAL_ESCROW_STATUSES, type TokenCap, type UniqueCreateEscrowParams, type UniqueCreateEscrowResult } from "./escrow-types.js";
import { type EscrowEvent, type EscrowLifecycleEventType, EventCursorExpiredError, type GetEventsParams, type GetEventsResult, type SubscribeOptions } from "./events.js";
import { type EstimateCallParams, type FeeBumpOptions, type FeeBumpResult, type FeeEstimate, type GuardResult, MaxFeeExceededError, SponsorshipGuardError, computeFeeEstimate } from "./fees.js";
import { EMPTY_SPAN_ATTRIBUTES, MISSING_FUNCTION_ERROR, TESTNET_NETWORK_PASSPHRASE, TESTNET_RPC_URL, U32_MAX, U64_MAX, abortReason, assertLedgerWindow, assertPositiveAmount, batchErrorMessage, contractAddressOf, decodeNonLifecycleEvent, isContractError, isRetentionError, lifecycleCallSigner, safeScValToNative, sendErrorName, trancheOf, utf8ByteLength } from "./internal.js";
import { LedgerClock, type LedgerTime, type LedgerTimeOptions, type LatestLedger } from "./ledger-time.js";
import { type AcceptParams, DEFAULT_WAIT_POLL_INTERVAL_MS, type EscrowPreconditionCode, EscrowPreconditionError, type LifecycleCall, type LifecycleMethod, PREPARED_AUTH_TTL_LEDGERS, type PrepareLifecycleParams, type PreparedLifecycleCall, type TopUpParams, type TransactionLifecycleOptions, type TransferPayeeParams, type WaitForStatusOptions, type WaitForStatusResult } from "./lifecycle.js";
import { type CreateStreamedEscrowParams, type VestingInfo, type WithdrawParams, validateVestingSchedule } from "./vesting.js";
import { type CreateMilestoneEscrowParams, type Milestone, type MilestoneEscrow, MilestoneEscrowPartialError, type MilestoneStatus, type RefundMilestoneParams, type ReleaseMilestoneParams, milestoneConditionRef, validateMilestoneSchedule } from "./milestones.js";
import { MAINNET_NETWORK_PASSPHRASE, MainnetNotAllowedError } from "./networks.js";
import { type ClaimRefundParams, type CloseFailedRoundOptions, type ContributeParams, type ContributionRecord, type CreatePooledEscrowParams, type CreatePooledQuorumEscrowParams, type PooledEscrow, type PooledPhaseInfo, pooledPhase, type SolvencyReport } from "./pooled.js";
import { canRefund as evaluateRefund, canRelease as evaluateRelease, type SettlementCheck, type SettlementCheckParams } from "./preflight.js";
import { DEFAULT_SUBMIT_MAX_FEE, OFFLINE_PREPARED_TX_TTL_LEDGERS, PREPARED_TX_TTL_LEDGERS, type PrepareCreateEscrowParams, type PrepareSettlementParams, type SubmitSignedOptions, type SubmitSignedResult } from "./prepare-submit.js";
import { RELAYED_AUTH_TTL_LEDGERS, type RelayedAuthorization, type RelayedAuthorizationParams, isRelayedAuthExpired } from "./relayed-auth.js";
import { type PrepareRotateReleaserParams, type PrepareRotateReleaserWithApprovalsParams, ROTATION_AUTH_TTL_LEDGERS, type RotationAuthorization, RotationAuthorizationError, RotationPreconditionError, assertRotationAuthScope, mergeRotationAuthorizations, parseRotationTransaction } from "./rotation.js";
import { type ApproveScheduleAllowanceParams, type CancelScheduleParams, type CreateScheduleParams, type FundNextOptions, type RecurringSchedule, ScheduleParamsError } from "./recurring.js";
import { RpcProviderPool } from "./rpc-providers.js";
import { decodeEscrowSnapshot } from "./event-snapshot.js";
import { assertTransactionSucceeded, resolveLifecycleOptions, sendAndConfirm, withStageTimeout } from "./transaction-lifecycle.js";

/** Contract `Error::NotPooled` code (`contracts/escrow/src/errors.rs`). */
const NOT_POOLED_CODE = 26;

/** A settlement caller can be a signer or an already-known address. */
function settlementAddress(caller: EscrowSigner | string): string {
  return typeof caller === "string" ? caller : signerAddress(caller);
}

/**
 * `create_escrow_with_uniqueness` is a single-releaser entry point with no
 * acceptance gate, release time or releaser set (contracts/escrow/src/create.rs),
 * so `unique` can't express those options. Throws before anything is sent.
 */
function assertUniqueCreatable(params: UniqueCreateEscrowParams): void {
  const unsupported: string[] = [];
  if (params.requiresAcceptance) unsupported.push("requiresAcceptance");
  if (params.releaseNotBefore !== undefined) unsupported.push("releaseNotBefore");
  // Quorum options belong to createQuorumEscrow; reject them if smuggled in.
  const extra = params as unknown as Record<string, unknown>;
  for (const key of ["releasers", "threshold"]) if (extra[key] !== undefined) unsupported.push(key);
  if (unsupported.length > 0) {
    throw new TypeError(
      `unique cannot be combined with ${unsupported.join(", ")}: create_escrow_with_uniqueness`
        + " is single-releaser with no acceptance gate or release time.",
    );
  }
}

type ReleaserSetFailure = {
  code: 13 | 14 | 17;
  name: "InvalidThreshold" | "TooManyReleasers" | "DuplicateReleaser";
  message: string;
  /** Message historically thrown by createQuorumEscrow; keep it stable. */
  existingMessage: string;
};

/** Returns the first invalid M-of-N set without choosing a caller's error shape. */
function releaserSetFailure(releasers: string[], threshold: number): ReleaserSetFailure | undefined {
  if (releasers.length === 0) {
    return {
      code: 13,
      name: "InvalidThreshold",
      message: "releasers must contain at least one address",
      existingMessage: "releasers must contain at least one address",
    };
  }
  if (releasers.length > MAX_RELEASERS) {
    const message = `releasers must contain at most ${MAX_RELEASERS} addresses, got ${releasers.length}`;
    return { code: 14, name: "TooManyReleasers", message, existingMessage: message };
  }
  if (new Set(releasers).size !== releasers.length) {
    return {
      code: 17,
      name: "DuplicateReleaser",
      message: "releasers must not contain duplicate addresses",
      existingMessage: "releasers must not contain duplicate addresses",
    };
  }
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > releasers.length) {
    const message = `threshold must be an integer between 1 and ${releasers.length}, got ${threshold}`;
    return { code: 13, name: "InvalidThreshold", message, existingMessage: message };
  }
  return undefined;
}

/**
 * Default ids per `getEscrows` batch used by
 * {@link EscrowClient.getRecentEscrows}: one chunk is one `getLedgerEntries`
 * call, matching the SDK read path's 200-key RPC cap.
 */
export const RECENT_ESCROWS_CHUNK_SIZE = 200;

/**
 * Cap on parallel chunked reads in {@link EscrowClient.getRecentEscrows}, so a
 * large `count` walks the id range briskly without flooding the RPC.
 */
export const RECENT_ESCROWS_MAX_CONCURRENCY = 8;

/**
 * The ids `getRecentEscrows(count, { before })` should read, newest first.
 *
 * Contract ids are dense and start at 0: `[0, nextEscrowId)` covers every escrow
 * ever created, and `nextEscrowId() === 0n` means none exist. `before` is an
 * exclusive upper bound, clamped to the live counter; `count` entries are
 * returned, or fewer when the walked range is shorter than `count`.
 *
 * @param nextEscrowId The contract's live `next_escrow_id()` counter.
 * @param count How many recent escrows were requested; non-negative.
 * @param before Optional exclusive upper id bound.
 * @returns The ids to read, strictly descending.
 */
export function recentEscrowIds(
  nextEscrowId: bigint,
  count: number,
  before?: bigint,
): bigint[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`count must be a non-negative integer, got ${count}`);
  }
  if (before !== undefined && before < 0n) {
    throw new RangeError(`before must be a non-negative escrow id, got ${before}`);
  }
  if (nextEscrowId <= 0n || count === 0) return [];

  const upper = before === undefined || before > nextEscrowId ? nextEscrowId : before;
  const total = upper <= BigInt(count) ? upper : BigInt(count);
  const ids: bigint[] = [];
  for (let id = upper - 1n; ids.length < Number(total); id -= 1n) ids.push(id);
  return ids;
}

/**
 * Thin client for the docforum-escrow Soroban contract. Wraps
 * `create_escrow`/`get_status`/`get_escrow`/`release`/`refund` with plain
 * TypeScript types and no manual XDR/signing plumbing.
 */
export class EscrowClient {
  /** Contract id of the escrow instance this client talks to. */
  readonly contractId: string;
  private rpcUrl: string;
  private readonly networkPassphrase: string;
  private rpc: RpcServer;
  private readonly rpcPool?: RpcProviderPool;
  private readonly instrumentation?: InstrumentationOptions;
  private readonly archivalBehavior: ArchivedEntryBehavior;
  private readonly restoreSigner?: Keypair;
  private readonly allowMainnet: boolean;
  private readonly allowHttp: boolean;
  /** "required": explicit opt-in; "auto": preset selected; "off": no automatic check. */
  private readonly networkVerification: "required" | "auto" | "off";
  /** Cached result of the network passphrase verification. */
  private networkVerified?: Promise<void>;
  /** "required": explicit opt-in; "auto": preset selected; "off": no automatic check. */
  private readonly contractVersionCheck: "required" | "auto" | "off";
  /** Cached `version()` result; `null` means the deployment has no `version()`. */
  private contractVersion?: Promise<string | null>;
  private contractVersionChecked = false;
  /** Cached ledger-clock reads behind `getLedgerTime` (issue #335). */
  private readonly ledgerClock: LedgerClock;
  private readonly lifecycleOptions?: TransactionLifecycleOptions;
  /** The deploy-time token allowlist once read; immutable, so safe to cache. */
  private knownAllowedTokens?: readonly string[];

  constructor(config: EscrowClientConfig) {
    this.contractId = config.contractId;
    this.rpcUrl = config.rpcUrl ?? config.rpcProviders?.[0]?.url ?? config.network?.rpcUrl ?? TESTNET_RPC_URL;
    this.networkPassphrase =
      config.networkPassphrase ?? config.network?.networkPassphrase ?? TESTNET_NETWORK_PASSPHRASE;
    this.allowMainnet = config.allowMainnet === true;
    this.lifecycleOptions = config.transaction;
    resolveLifecycleOptions(config.transaction);
    if (this.networkPassphrase === MAINNET_NETWORK_PASSPHRASE && !this.allowMainnet) {
      throw new MainnetNotAllowedError();
    }
    // No network I/O here: verification is lazy (see ensureNetworkVerified).
    this.networkVerification =
      config.verifyNetwork === true
        ? "required"
        : config.verifyNetwork === false
          ? "off"
          : config.network
            ? "auto"
            : "off";
    this.contractVersionCheck =
      config.verifyContractVersion === true
        ? "required"
        : config.verifyContractVersion === false
          ? "off"
          : config.network
            ? "auto"
            : "off";
    this.allowHttp = config.allowHttp ?? config.network?.allowHttp ?? false;
    this.instrumentation = config.onEvent
      ? { ...config.instrumentation, onEvent: config.onEvent }
      : config.instrumentation;
    const providerConfigs = config.rpcProviders ?? [{ url: this.rpcUrl }];
    this.rpcPool = config.rpcProviders
      ? new RpcProviderPool(providerConfigs, {
          networkPassphrase: this.networkPassphrase,
          allowHttp: this.allowHttp,
          instrumentation: this.instrumentation,
        })
      : undefined;
    this.rpc = new RpcServer(this.rpcUrl, { allowHttp: this.allowHttp });
    this.ledgerClock = new LedgerClock(() => this.latestLedger());
    this.archivalBehavior = config.archivalBehavior ?? "error";
    this.restoreSigner = config.restoreSigner;
  }

  /**
   * Builds an `EscrowClient` for the instance owned by `integrator`, looked up
   * through `factoryClient`. Throws if the integrator has no deployed instance
   * yet — deploy one with `FactoryClient.deployInstance` first.
   */
  static async forIntegrator(
    factoryClient: FactoryClientType,
    integrator: string,
  ): Promise<EscrowClient> {
    const instance = await factoryClient.getInstance(integrator);
    if (!instance) {
      throw new Error(`No escrow instance is deployed for integrator ${integrator}.`);
    }
    return new EscrowClient({
      contractId: instance.contractId,
      rpcUrl: factoryClient.rpcUrl,
      networkPassphrase: factoryClient.networkPassphrase,
    });
  }

  /**
   * Verifies once (and caches) that the RPC's reported network passphrase
   * matches the configured one. A mismatch throws `NetworkMismatchError` so a
   * custom `rpcUrl` cannot silently point a client at another network. Calling
   * this is an explicit request, so an RPC without `getNetwork` is an error. A
   * rejection is not cached, so a transient RPC failure is retryable.
   */
  verifyNetwork(): Promise<void> {
    return this.runNetworkVerification(true);
  }

  private runNetworkVerification(required: boolean): Promise<void> {
    if (!this.networkVerified) {
      const rpc = this.rpc as Partial<Pick<RpcServer, "getNetwork">>;
      if (typeof rpc.getNetwork !== "function") {
        // Not cached: a later explicit request must still fail loudly.
        return required
          ? Promise.reject(
              new Error("Cannot verify the network: the RPC client does not implement getNetwork()."),
            )
          : Promise.resolve();
      }
      const getNetwork = rpc.getNetwork.bind(rpc);
      this.networkVerified = (async () => {
        const rpcNetwork = await getNetwork();
        if (rpcNetwork.passphrase !== this.networkPassphrase) {
          throw new NetworkMismatchError(this.networkPassphrase, rpcNetwork.passphrase);
        }
      })();
      this.networkVerified.catch(() => {
        this.networkVerified = undefined;
      });
    }
    return this.networkVerified;
  }

  /**
   * Gate on every network call path: lazily verifies the RPC's passphrase once
   * (see `verifyNetwork()`), then reuses the cached result. A no-op unless a
   * `network` preset was selected or `verifyNetwork: true` was passed; with a
   * preset only, an RPC without `getNetwork` is skipped rather than failing.
   */
  private async ensureNetworkVerified(): Promise<void> {
    await this.ensureNetworkPassphrase();
    await this.ensureContractVersionChecked();
  }

  private async ensureNetworkPassphrase(): Promise<void> {
    if (this.rpcPool) {
      const selected = await this.rpcPool.select();
      this.rpc = selected.rpc;
      this.rpcUrl = selected.url;
    }
    if (this.networkVerification === "off") return;
    await this.runNetworkVerification(this.networkVerification === "required");
  }

  /**
   * Reads the contract's semantic version once and caches it. Resolves to `null`
   * for an older deployment with no `version()` function. A failed lookup
   * rejects and isn't cached, so a transient RPC failure is retryable.
   */
  getContractVersion(): Promise<string | null> {
    if (!this.contractVersion) {
      this.contractVersion = (async () => {
        await this.ensureNetworkPassphrase();
        try {
          const tx = await this.contractClient().version();
          return tx.result;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (MISSING_FUNCTION_ERROR.test(message)) return null;
          throw error;
        }
      })();
      this.contractVersion.catch(() => {
        this.contractVersion = undefined;
      });
    }
    return this.contractVersion;
  }

  /**
   * Checks the contract against `SUPPORTED_CONTRACT_VERSIONS`. Calling this is
   * an explicit request, so an older deployment with no `version()` is rejected
   * with `UnsupportedContractVersionError`, like any unsupported version.
   */
  async verifyContractVersion(): Promise<void> {
    const version = await this.getContractVersion();
    if (version === null || !isSupportedContractVersion(version)) {
      throw new UnsupportedContractVersionError(this.contractId, version);
    }
  }

  private async ensureContractVersionChecked(): Promise<void> {
    if (this.contractVersionCheck === "off" || this.contractVersionChecked) return;
    if (this.contractVersionCheck === "required") {
      await this.verifyContractVersion();
    } else {
      let version: string | null;
      try {
        version = await this.getContractVersion();
      } catch {
        return; // A failed lookup says nothing about the version; retry next call.
      }
      if (version !== null && !isSupportedContractVersion(version)) {
        throw new UnsupportedContractVersionError(this.contractId, version);
      }
    }
    this.contractVersionChecked = true;
  }

  private contractClient(signer?: EscrowSigner): EscrowContractClient {
    const effectiveSigner = signer ?? (this.archivalBehavior === "auto" ? this.restoreSigner : undefined);
    return new EscrowContractClient({
      contractId: this.contractId,
      rpcUrl: this.rpcUrl,
      networkPassphrase: this.networkPassphrase,
      allowHttp: this.allowHttp,
      ...(effectiveSigner
        ? {
            publicKey: signerAddress(effectiveSigner),
            signTransaction: contractSigner(effectiveSigner, this.networkPassphrase),
          }
        : {}),
    });
  }

  /** Non-secret attributes shared by every span of one contract call. */
  private spanAttributes(method: string, escrowId?: bigint, address?: string): EscrowSpanAttributes {
    const attributes: EscrowSpanAttributes = {
      "contract.id": this.contractId,
      "contract.function": method,
    };
    if (escrowId !== undefined) attributes["escrow.id"] = escrowId.toString();
    if (address && this.instrumentation?.includeAddresses) attributes["account.address"] = address;
    return attributes;
  }

  /** `spanAttributes` only when instrumentation is on; otherwise no allocation. */
  private spanAttributesIfEnabled(method: string, escrowId?: bigint, address?: string): EscrowSpanAttributes {
    return isInstrumentationEnabled(this.instrumentation)
      ? this.spanAttributes(method, escrowId, address)
      : EMPTY_SPAN_ATTRIBUTES;
  }

  /**
   * Simulate, sign, submit and confirm one write call, recording one span per
   * phase. With instrumentation disabled it skips every span allocation and
   * takes the shortest path (`send()`, which polls to completion).
   */
  private async invoke<T>(
    method: string,
    escrowId: bigint | undefined,
    build: () => Promise<AssembledTransaction<T>>,
    hooks: { beforeSign?: (tx: AssembledTransaction<T>) => Promise<void>; address?: string } = {},
  ): Promise<SentTransaction<T>> {
    await this.ensureNetworkVerified();
    const attributes = this.spanAttributesIfEnabled(method, escrowId, hooks.address);
    let tx: AssembledTransaction<T>;
    try {
      tx = await tracePhase(this.instrumentation, "simulate", attributes, build);
    } catch (error) {
      throw toEscrowError(error, "simulation");
    }
    let isReadCall: boolean;
    try {
      isReadCall = tx.isReadCall;
    } catch (error) {
      // Stellar SDK defers a failed simulation error until the transaction
      // result is inspected; surface it as the typed contract error here.
      throw toEscrowError(error, "simulation");
    }
    if (isReadCall) {
      throw new Error(`${method} was simulated as a read call; no transaction was sent.`);
    }
    await tracePhase(this.instrumentation, "sign", attributes, async () => {
      if (hooks.beforeSign) await hooks.beforeSign(tx);
      await tx.sign();
    });

    if (!isInstrumentationEnabled(this.instrumentation)) {
      try {
        return assertTransactionSucceeded(await tx.send());
      } catch (error) {
        throw toEscrowError(error, "submission");
      }
    }

    const submitSpan = beginPhase(this.instrumentation, "submit", attributes);
    const confirmSpan = beginPhase(this.instrumentation, "confirm", attributes);
    let submitted = false;
    try {
      // `send()` submits and polls to a terminal state. `onSubmitted` marks
      // the submit/confirm boundary so the two phases are timed separately.
      const sent = await tx.send({
        onSubmitted: (response?: Api.SendTransactionResponse) => {
          submitted = true;
          if (response?.hash) {
            submitSpan.attributes["tx.hash"] = response.hash;
            confirmSpan.attributes["tx.hash"] = response.hash;
          }
          submitSpan.end();
          confirmSpan.start();
        },
      });
      if (!submitted) {
        submitSpan.end();
        confirmSpan.start();
      }
      const hash = sent.sendTransactionResponse?.hash;
      if (hash) {
        submitSpan.attributes["tx.hash"] = hash;
        confirmSpan.attributes["tx.hash"] = hash;
      }
      const attempts = sent.getTransactionResponseAll?.length ?? 0;
      if (attempts > 0) confirmSpan.attributes["retry.count"] = Math.max(0, attempts - 1);
      assertTransactionSucceeded(sent);
      confirmSpan.end();
      return sent;
    } catch (error) {
      if (!submitted) submitSpan.end(error);
      confirmSpan.end(error);
      throw toEscrowError(error, "submission");
    }
  }

  /**
   * Locks `amount` of `token` from `payer`, held for `payee`. Returns the new
   * escrow's id and the funding transaction's hash.
   *
   * With `unique: true` (issue #469) creation is idempotent per `(payer,
   * conditionRef)`: a retry returns the existing escrow with `existing: true`
   * and no transaction. See {@link UniqueCreateEscrowResult}.
   */
  createEscrow(params: UniqueCreateEscrowParams): Promise<UniqueCreateEscrowResult>;
  createEscrow(params: CreateEscrowParams): Promise<CreatedEscrow>;
  async createEscrow(
    params: CreateEscrowParams | UniqueCreateEscrowParams,
  ): Promise<CreatedEscrow | UniqueCreateEscrowResult> {
    if (params.unique === true) assertUniqueCreatable(params);
    if (params.amount <= 0n) {
      throw new Error(`InvalidAmount (error 2): amount must be a positive raw amount, got ${params.amount}`);
    }
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new Error(
        `conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} bytes, got ${utf8ByteLength(params.conditionRef)}`
      );
    }
    if ((params.feeRecipient === undefined) !== (params.feeBps === undefined)) {
      throw new TypeError("feeRecipient and feeBps must be given together, or both omitted");
    }
    if (params.feeBps !== undefined && (!Number.isInteger(params.feeBps) || params.feeBps < 0 || params.feeBps > MAX_FEE_BPS)) {
      throw new RangeError(`feeBps must be an integer between 0 and ${MAX_FEE_BPS} (10 %)`);
    }
    if (params.feeRecipient === this.contractId) {
      throw new Error(
        "InvalidFee (error 35): feeRecipient must not be the escrow contract's own address."
      );
    }
    if (params.refundTo === this.contractId) {
      throw new Error(
        "InvalidRefundTo (error 21): refundTo must not be the escrow contract's own address."
      );
    }
    if (
      params.releaseNotBefore !== undefined &&
      params.refundAfter !== undefined &&
      params.releaseNotBefore > params.refundAfter
    ) {
      throw new Error(
        "InvalidReleaseNotBefore (error 22): releaseNotBefore must not be later than refundAfter."
      );
    }
    if (params.requiresAcceptance && (params.feeRecipient !== undefined || params.feeBps !== undefined)) {
      throw new TypeError("requiresAcceptance cannot be combined with feeRecipient or feeBps.");
    }
    const client = this.contractClient(params.payer);
    const createParams = {
      payer: signerAddress(params.payer),
      payee: params.payee,
      token: params.token,
      amount: params.amount,
      condition_ref: params.conditionRef,
      releaser: params.releaser,
      refund_after: params.refundAfter,
      notify_payee: params.notifyPayee ?? false,
      refund_to: params.refundTo,
      fee_recipient: params.feeRecipient,
      fee_bps: params.feeBps,
    };
    if (params.requiresAcceptance && (params.notifyPayee || params.releaseNotBefore !== undefined)) {
      throw new Error("requiresAcceptance cannot be combined with notifyPayee or releaseNotBefore.");
    }
    if (params.unique === true) return this.createUniqueEscrow(params, client, createParams);
    const sent = await this.invoke(
      "create_escrow",
      undefined,
      () => params.requiresAcceptance
        ? client.create_escrow_with_acceptance({
            payer: createParams.payer,
            payee: createParams.payee,
            token: createParams.token,
            amount: createParams.amount,
            condition_ref: createParams.condition_ref,
            releaser: createParams.releaser,
            refund_after: createParams.refund_after,
            requires_acceptance: true,
            refund_to: createParams.refund_to,
          })
        : params.releaseNotBefore === undefined
        ? client.create_escrow(createParams)
        : client.create_escrow_release_time({
            ...createParams,
            release_not_before: params.releaseNotBefore,
          }),
      { address: signerAddress(params.payer) },
    );
    return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * The `unique: true` path of `createEscrow`: `create_escrow_with_uniqueness`
   * with `create_escrow`'s exact arguments plus `unique_ref: true`. A
   * `DuplicateConditionRef` at simulation or at submission (for example a
   * resubmitted transaction that already landed) resolves to the existing
   * escrow instead of an error.
   */
  private async createUniqueEscrow(
    params: UniqueCreateEscrowParams,
    client: EscrowContractClient,
    createParams: Parameters<EscrowContractClient["create_escrow"]>[0],
  ): Promise<UniqueCreateEscrowResult> {
    try {
      const sent = await this.invoke(
        "create_escrow_with_uniqueness",
        undefined,
        () => client.create_escrow_with_uniqueness({ ...createParams, unique_ref: true }),
        { address: createParams.payer },
      );
      return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash, existing: false };
    } catch (error) {
      if (!isContractError(error, "DuplicateConditionRef")) throw error;
      return this.recoverUniqueEscrow(params, createParams.payer, error);
    }
  }

  /** Resolves a `DuplicateConditionRef` to the existing escrow, checking its terms while readable. */
  private async recoverUniqueEscrow(
    params: UniqueCreateEscrowParams,
    payer: string,
    cause: unknown,
  ): Promise<UniqueCreateEscrowResult> {
    const escrowId = await this.getUniqueEscrow(payer, params.conditionRef);
    // The contract reported a duplicate but the index read found none: surface
    // the contract's own error rather than invent an id.
    if (escrowId === undefined) throw toEscrowError(cause);
    let stored: Escrow;
    try {
      stored = await this.getEscrow(escrowId);
    } catch (error) {
      // Settled: the record is reclaimed (docs/adr/0013) and get_escrow answers
      // NotFunded, but the uniqueness index survives. Report the id and its
      // terminal status; the terms can no longer be checked.
      if (error instanceof NotFundedError || error instanceof NotFoundError) {
        return { escrowId, txHash: undefined, existing: true, status: await this.getStatus(escrowId) };
      }
      throw error;
    }
    const expected = { payee: params.payee, token: params.token, amount: params.amount };
    const actual = { payee: stored.payee, token: stored.token, amount: stored.amount };
    if (expected.payee !== actual.payee || expected.token !== actual.token || expected.amount !== actual.amount) {
      throw new UniqueEscrowMismatchError(escrowId, expected, actual, { cause });
    }
    return { escrowId, txHash: undefined, existing: true, status: stored.status };
  }

  /**
   * Read-only: the escrow id indexed for `(payer, conditionRef)` by a
   * `unique: true` creation (issue #469, contract `get_unique_escrow`), or
   * `undefined` if there is none. The index is per payer, and it survives
   * settlement, so the id may belong to an escrow that has since settled (use
   * `getStatus`). Escrows created without `unique` are never indexed.
   */
  async getUniqueEscrow(payer: EscrowSigner | string, conditionRef: string): Promise<bigint | undefined> {
    await this.ensureNetworkVerified();
    const client = this.contractClient();
    try {
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_unique_escrow"),
        () => client.get_unique_escrow({ payer: settlementAddress(payer), condition_ref: conditionRef }),
      );
      return tx.result ?? undefined;
    } catch (error) {
      throw toEscrowError(error);
    }
  }

  /** Creates a fixed-total linear vesting stream with an optional cliff. */
  async createStreamedEscrow(
    params: CreateStreamedEscrowParams,
  ): Promise<{ escrowId: bigint; txHash: string }> {
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new Error(
        `conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} bytes, got ${utf8ByteLength(params.conditionRef)}`,
      );
    }
    if (params.amount <= 0n) throw new RangeError(`amount must be positive, got ${params.amount}`);
    validateVestingSchedule(params.schedule);
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "create_streamed_escrow",
      undefined,
      () => client.create_streamed_escrow({
        payer: signerAddress(params.payer),
        payee: params.payee,
        token: params.token,
        amount: params.amount,
        condition_ref: params.conditionRef,
        releaser: params.releaser,
        refund_after: params.refundAfter,
        schedule: {
          start: params.schedule.start,
          end: params.schedule.end,
          cliff: params.schedule.cliff,
        },
      }),
      { address: signerAddress(params.payer) },
    );
    return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /** Reads the current schedule, vested amount, withdrawn amount, and claimable amount. */
  async getVesting(escrowId: bigint): Promise<VestingInfo> {
    await this.ensureNetworkVerified();
    const client = this.contractClient();
    try {
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_vesting", escrowId),
        () => client.get_vesting({ escrow_id: escrowId }),
      );
      const data: GeneratedVestingInfo = tx.result.unwrap();
      return {
        schedule: {
          start: data.schedule.start,
          end: data.schedule.end,
          cliff: data.schedule.cliff ?? undefined,
        },
        totalAmount: data.total_amount,
        vestedAmount: data.vested_amount,
        withdrawnAmount: data.withdrawn_amount,
        claimableAmount: data.claimable_amount,
      };
    } catch (error) {
      throw toEscrowError(error);
    }
  }

  /** Withdraws the currently claimable vested amount to the stream payee. */
  async withdraw(params: WithdrawParams): Promise<{ amount: bigint; txHash: string }> {
    const client = this.contractClient(params.payee);
    const sent = await this.invoke(
      "withdraw",
      params.escrowId,
      () => client.withdraw({ escrow_id: params.escrowId, payee: signerAddress(params.payee) }),
      { address: signerAddress(params.payee) },
    );
    return { amount: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Read-only: `decimals`, `symbol` and `name` for `token`, read from the
   * SEP-41 contract over this client's RPC and cached per contract address.
   * Pass the returned `decimals` to `parseAmount`/`formatAmount` instead of
   * assuming 7.
   */
  async getTokenInfo(token: string): Promise<TokenInfo> {
    await this.ensureNetworkVerified();
    return readTokenInfo(
      token,
      rpcTokenInfoSource({ rpcUrl: this.rpcUrl, networkPassphrase: this.networkPassphrase }),
    );
  }

  /**
   * Reads the immutable deploy-time token allowlist (issue #299). An
   * **empty** array means any token is accepted, preserving the legacy
   * behavior. The list can never change after deployment, so verify it
   * once instead of trusting deployment notes.
   */
  async getAllowedTokens(): Promise<string[]> {
    try {
      const client = this.contractClient();
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_allowed_tokens"),
        () => client.get_allowed_tokens(),
      );
      this.knownAllowedTokens = [...tx.result];
      return tx.result;
    } catch (error) {
      throw toEscrowError(error);
    }
  }

  /**
   * Reads the immutable deploy-time per-token amount caps (issue #56). A
   * token absent from the returned list is uncapped; an empty array means
   * no token is capped. The caps can never change after deployment, so verify
   * them once instead of trusting deployment notes.
   */
  async getTokenCaps(): Promise<TokenCap[]> {
    try {
      const client = this.contractClient();
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_token_caps"),
        () => client.get_token_caps(),
      );
      return tx.result.map((cap) => ({ token: cap.token, maxAmount: cap.max_amount }));
    } catch (error) {
      throw toEscrowError(error);
    }
  }

  /** Read-only status query. Throws if `escrowId` doesn't exist. */
  async getStatus(escrowId: bigint): Promise<EscrowStatus> {
    try {
      const client = this.contractClient();
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_status", escrowId),
        () => client.get_status({ escrow_id: escrowId }),
      );
      const status: GeneratedEscrowStatus = tx.result.unwrap();
      return status.tag;
    } catch (error) {
      throw toEscrowError(error);
    }
  }

  /**
   * Locks `amount` on behalf of an M-of-N releaser set (docs/adr/0007): the
   * escrow settles only with `threshold` distinct approvals from
   * `releasers`. Same validation and returned shape as `createEscrow`.
   */
  async createQuorumEscrow(
    params: CreateQuorumEscrowParams
  ): Promise<{ escrowId: bigint; txHash: string }> {
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new Error(
        `conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} bytes, got ${utf8ByteLength(params.conditionRef)}`
      );
    }
    const releaserFailure = releaserSetFailure(params.releasers, params.threshold);
    if (releaserFailure) throw new Error(releaserFailure.existingMessage);
    if (params.amount <= 0n) {
      throw new Error(`InvalidAmount (error 2): amount must be a positive raw amount, got ${params.amount}`);
    }
    if (params.refundTo === this.contractId) {
      throw new Error(
        "InvalidRefundTo (error 21): refundTo must not be the escrow contract's own address."
      );
    }
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "create_escrow_with_releasers",
      undefined,
      () =>
        client.create_escrow_with_releasers({
          payer: signerAddress(params.payer),
          payee: params.payee,
          token: params.token,
          amount: params.amount,
          condition_ref: params.conditionRef,
          releasers: params.releasers,
          threshold: params.threshold,
          refund_after: params.refundAfter,
          notify_payee: params.notifyPayee ?? false,
          refund_to: params.refundTo,
        }),
      { address: signerAddress(params.payer) },
    );
    return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Waits for `escrowId` to reach one of `targetStatuses`, polling `getStatus`
   * until it does. Resolves with `{ escrowId, status }` rather than a full
   * escrow, because a settled escrow's record is reclaimed (docs/adr/0013).
   *
   * Rejects with {@link WaitTimeoutError} when `timeoutMs` elapses, and also
   * when the escrow settles on a terminal status outside the target set (for
   * example, waiting for `Released` but the escrow was `Refunded`) — in both
   * cases `lastStatus` is what was last observed. An unknown `escrowId`
   * rejects with the same `NotFoundError` `getStatus` raises. Aborting via
   * `signal` rejects with the signal's `reason` (an `AbortError` by default).
   *
   * No timer or poll survives resolution, rejection or abort.
   *
   * @param escrowId The escrow to watch.
   * @param targetStatuses The statuses that resolve the wait; must not be empty.
   * @param options Deadline, poll interval and cancellation signal.
   */
  async waitForStatus(
    escrowId: bigint,
    targetStatuses: ReadonlyArray<EscrowStatus>,
    options: WaitForStatusOptions,
  ): Promise<WaitForStatusResult> {
    const { timeoutMs, signal } = options;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WAIT_POLL_INTERVAL_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive number of milliseconds.");
    }
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 1) {
      throw new RangeError("pollIntervalMs must be at least 1.");
    }
    if (targetStatuses.length === 0) throw new RangeError("targetStatuses must name at least one status.");
    if (signal?.aborted) throw abortReason(signal);

    const targets = new Set(targetStatuses);
    return new Promise<WaitForStatusResult>((resolve, reject) => {
      let lastStatus: EscrowStatus | undefined;
      let settled = false;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

      // Every settle path runs cleanup, so no timer or abort listener outlives the wait.
      const settle = (complete: () => void): void => {
        if (settled) return;
        settled = true;
        if (pollTimer !== undefined) clearTimeout(pollTimer);
        if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
        pollTimer = deadlineTimer = undefined;
        signal?.removeEventListener("abort", onAbort);
        complete();
      };
      const fail = (error: unknown): void => settle(() => reject(error));
      const timeoutError = (message: string): WaitTimeoutError =>
        new WaitTimeoutError(message, lastStatus, [...targetStatuses]);
      // A read already in flight when this fires must not schedule another poll.
      function onAbort(): void { if (signal) fail(abortReason(signal)); }

      deadlineTimer = setTimeout(() => {
        fail(timeoutError(
          `waitForStatus for escrow ${escrowId} timed out after ${timeoutMs}ms`
          + ` (last status: ${lastStatus ?? "none observed"}).`,
        ));
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });

      const poll = async (): Promise<void> => {
        pollTimer = undefined;
        if (settled) return;
        let status: EscrowStatus;
        try {
          status = await this.getStatus(escrowId);
        } catch (error) {
          fail(error);
          return;
        }
        if (settled) return;
        lastStatus = status;
        if (targets.has(status)) {
          settle(() => resolve({ escrowId, status }));
          return;
        }
        if (TERMINAL_ESCROW_STATUSES.has(status)) {
          fail(timeoutError(
            `Escrow ${escrowId} settled as ${status}, outside the target set`
            + ` (${[...targets].join(", ")}).`,
          ));
          return;
        }
        pollTimer = setTimeout(() => { void poll(); }, pollIntervalMs);
      };
      void poll();
    });
  }

  /**
   * Read-only: fetches many escrows in batched `getLedgerEntries` RPC calls
   * (up to 200 keys per call) instead of one simulation per id. Returns a
   * `Map` in the order of `ids`, with `undefined` for missing/reclaimed ids.
   * Throws {@link ArchivedEntryError} if an entry's TTL has expired.
   */
  async getEscrows(ids: readonly bigint[]): Promise<Map<bigint, Escrow | undefined>> {
    const result = new Map<bigint, Escrow | undefined>();
    if (ids.length === 0) return result;

    await this.ensureNetworkVerified();

    const uniqueIds: bigint[] = [];
    for (const id of ids) {
      if (!result.has(id)) {
        result.set(id, undefined);
        uniqueIds.push(id);
      }
    }

    const MAX_LEDGER_ENTRIES_PER_CALL = 200;
    for (let i = 0; i < uniqueIds.length; i += MAX_LEDGER_ENTRIES_PER_CALL) {
      const chunkIds = uniqueIds.slice(i, i + MAX_LEDGER_ENTRIES_PER_CALL);
      const keyToId = new Map<string, bigint>();
      const keys = chunkIds.map((id) => {
        const key = escrowLedgerKey(this.contractId, id);
        keyToId.set(key.toXDR("base64"), id);
        return key;
      });

      const response = await this.rpc.getLedgerEntries(...keys);
      for (const entry of response.entries ?? []) {
        if (
          entry.liveUntilLedgerSeq !== undefined &&
          entry.liveUntilLedgerSeq < response.latestLedger
        ) {
          throw new ArchivedEntryError("getEscrows", "error");
        }
        const id = keyToId.get(entry.key.toXDR("base64"));
        if (id === undefined) continue;
        result.set(id, decodeEscrowDataFromScVal(entry.val.contractData().val()));
      }
    }

    return result;
  }

  /**
   * Read-only: the next id a creation entry point will assign, from the
   * contract's `next_escrow_id()` counter view (issue #537). Ids are dense and
   * start at 0, so `0n` means no escrow exists yet and `n` means ids
   * `[0, n)` were all assigned — exactly the range a dashboard without an
   * indexer needs to walk.
   */
  async nextEscrowId(): Promise<bigint> {
    try {
      const client = this.contractClient();
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("next_escrow_id"),
        () => client.next_escrow_id(),
      );
      return BigInt(tx.result);
    } catch (error) {
      throw toEscrowError(error);
    }
  }

  /**
   * Read-only: the `count` most recent escrows, newest first (issue #537).
   *
   * Reads {@link nextEscrowId} once, then walks ids downwards through the
   * batched {@link getEscrows} read path in chunks of
   * {@link RECENT_ESCROWS_CHUNK_SIZE} ids, with at most
   * {@link RECENT_ESCROWS_MAX_CONCURRENCY} chunks in flight so a large
   * `count` cannot flood the RPC. Each entry carries `{ id, escrow, status }`:
   * `escrow` is the full stored record while it exists and `undefined` for a
   * settled escrow whose record was reclaimed (docs/adr/0013), in which case
   * `status` still answers via {@link getStatus}. Fewer than `count` entries
   * come back when the walked range is shorter, including `[]` when the
   * contract has no escrows.
   *
   * @param count How many recent escrows to return; a non-negative integer.
   * @param options Optional exclusive `before` id bound plus chunk size and
   * concurrency overrides for testing.
   */
  async getRecentEscrows(
    count: number,
    options: GetRecentEscrowsOptions = {},
  ): Promise<RecentEscrow[]> {
    const ids = recentEscrowIds(await this.nextEscrowId(), count, options.before);
    if (ids.length === 0) return [];

    const chunkSize = Math.min(
      Math.max(Math.trunc(options.chunkSize ?? RECENT_ESCROWS_CHUNK_SIZE), 1),
      RECENT_ESCROWS_CHUNK_SIZE,
    );
    const concurrency = Math.min(
      Math.max(Math.trunc(options.concurrency ?? RECENT_ESCROWS_MAX_CONCURRENCY), 1),
      RECENT_ESCROWS_MAX_CONCURRENCY,
    );

    // One chunk per getEscrows batch keeps each RPC call at/below the read
    // path's 200-key cap; chunks are collected into per-chunk buckets so the
    // returned order stays strictly newest-first regardless of which bounded
    // worker finishes first.
    const chunks: bigint[][] = [];
    for (let start = 0; start < ids.length; start += chunkSize) {
      chunks.push(ids.slice(start, start + chunkSize));
    }
    const buckets: RecentEscrow[][] = chunks.map(() => []);

    let nextChunk = 0;
    const workers = Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
      for (;;) {
        const index = nextChunk;
        nextChunk += 1;
        if (index >= chunks.length) return;
        const chunk = chunks[index];
        const bucket = buckets[index];
        const records = await this.getEscrows(chunk);
        for (const id of chunk) {
          const escrow = records.get(id);
          bucket.push({
            id,
            escrow,
            status: escrow !== undefined ? escrow.status : await this.getStatus(id),
          });
        }
      }
    });
    await Promise.all(workers);

    return buckets.flat();
  }

  /**
   * Read-only: everything stored about `escrowId` — including the
   * `releasers` set, its `threshold` and `refundAfter`, which payees should
   * check before relying on a `Funded` escrow (docs/adr/0004, threat model
   * T8). Throws if `escrowId` doesn't exist, **and also once the escrow has
   * settled**: its record is reclaimed (docs/adr/0013). Use `getStatus` for a
   * settled id and the `ESCROW` state event for its history.
   */
  async getEscrow(escrowId: bigint): Promise<Escrow> {
    await this.ensureNetworkVerified();
    const client = this.contractClient();
    let tx: Awaited<ReturnType<EscrowContractClient["get_escrow"]>>;
    try {
      tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_escrow", escrowId),
        () => client.get_escrow({ escrow_id: escrowId }),
      );
    } catch (error) {
      throw toEscrowError(error);
    }
    let data: GeneratedEscrowData;
    try {
      data = tx.result.unwrap();
    } catch (error) {
      // The generated bindings embed the current contract spec. A testnet
      // deployment that predates a newly added `EscrowData` field still
      // returns a valid map, but the SDK's positional struct decoder can
      // mis-read it (for example before `release_not_before` existed).
      // Decode the same map by field name so reads keep working across
      // deployed contract versions (issue #224).
      const retval = error instanceof TypeError
        ? tx.simulationData.result?.retval
        : undefined;
      if (retval?.switch().name === "scvMap") {
        return decodeEscrowDataFromScVal(retval);
      }
      // A contract error (for example `NotFound` once a settled escrow's
      // record is reclaimed) comes back as an `Err` carrying only the
      // spec's doc text, which is often empty. The simulation error still
      // names the code, so map it from there.
      const simulation = (tx as { simulation?: Api.SimulateTransactionResponse }).simulation;
      if (!(error instanceof TypeError) && simulation && Api.isSimulationError(simulation)) {
        throw toEscrowError(new Error(simulation.error, { cause: error }));
      }
      throw error;
    }
    return {
      payer: data.payer,
      payee: data.payee,
      token: data.token,
      amount: data.amount,
      conditionRef: data.condition_ref,
      releasers: data.releasers,
      threshold: data.threshold,
      // The generated client decodes a contract `None` as `null`; the
      // public surface uses `undefined` for "no deadline" (consistent
      // with `CreateEscrowParams.refundAfter` being absent).
      refundAfter: data.refund_after ?? undefined,
      notifyPayee: data.notify_payee,
      refundTo: data.refund_to,
      releaseNotBefore: data.release_not_before ?? undefined,
      feeRecipient: data.fee_recipient ?? undefined,
      feeBps: data.fee_bps ?? undefined,
      requiresAcceptance: data.requires_acceptance,
      acceptedAt: data.accepted_at ?? undefined,
      status: data.status.tag,
    };
  }

  /**
   * Creates a milestone escrow: one single-tranche escrow per entry in
   * `milestones`, created in schedule order.
   *
   * The deployed contract is single-tranche, so a milestone schedule is
   * modelled client-side as a *group* of escrows rather than a new contract
   * entry point. That keeps every guarantee the contract already gives —
   * per-tranche releaser auth, refund deadlines, `Funded`/`Released` state —
   * and needs no contract change. Trade-offs, all visible in the return
   * value:
   *  - each tranche is its own escrow, so `releaseMilestone` /
   *    `refundMilestone` act on one `escrowId` at a time;
   *  - `payer` signs one transaction per tranche, so a group costs N
   *    transactions ("N tranches = N escrows" is logged in `conditionRef`
   *    as `<conditionRef>#m<i+1>/<n>`);
   *  - creation is sequential and not atomic: if tranche *k* fails, the
   *    earlier escrows already exist and are funded. The thrown
   *    `MilestoneEscrowPartialError` carries their ids so the caller can
   *    release or refund them.
   *
   * `milestones` must be positive and sum exactly to `amount`, validated
   * before the first transaction (`MilestoneScheduleError`).
   */
  async createMilestoneEscrow(params: CreateMilestoneEscrowParams): Promise<MilestoneEscrow> {
    validateMilestoneSchedule(params.milestones, params.amount);

    // Validate every tagged ref up front: failing on tranche 3 after 2
    // funded escrows exist is exactly the partial state this API must avoid.
    const refs = params.milestones.map((_, index) =>
      milestoneConditionRef(params.conditionRef, index, params.milestones.length),
    );

    const created: Milestone[] = [];
    const { milestones: schedule, ...escrowParams } = params;
    for (const [index, amount] of schedule.entries()) {
      try {
        const { escrowId } = await this.createEscrow({
          ...escrowParams,
          amount,
          conditionRef: refs[index],
        });
        created.push({ index, amount, escrowId, status: "unreleased" });
      } catch (error) {
        throw new MilestoneEscrowPartialError(
          created.map((milestone) => milestone.escrowId),
          created.length,
          schedule.length,
          error,
        );
      }
    }

    return {
      milestones: created,
      escrowIds: created.map((milestone) => milestone.escrowId),
    };
  }

  /**
   * Releases one tranche to the payee. `caller` must be that tranche's
   * `releaser`; out-of-order release is fine. Each tranche can be released
   * at most once, because each is its own single-tranche escrow. Returns the
   * transaction's hash.
   */
  async releaseMilestone(params: ReleaseMilestoneParams): Promise<{ txHash: string }> {
    const { escrowId } = trancheOf(params.escrow, params.milestoneIndex);
    return this.release({ escrowId, caller: params.caller });
  }

  /** Refunds one unreleased tranche to its `refundTo` — same rules as `refund`. */
  async refundMilestone(params: RefundMilestoneParams): Promise<{ txHash: string }> {
    const { escrowId } = trancheOf(params.escrow, params.milestoneIndex);
    return this.refund({ escrowId, caller: params.caller });
  }

  /**
   * Read-only: re-reads every tranche's escrow and reports it as
   * `"unreleased"` (`Funded`), `"released"` (`Released`), `"refunded"`
   * (`Refunded`), or `"cancelled"` (`Cancelled`). One `get_escrow` per tranche.
   */
  async getMilestones(escrow: MilestoneEscrow): Promise<Milestone[]> {
    return Promise.all(
      escrow.milestones.map(async ({ index, amount, escrowId }) => {
        const status = (await this.getEscrow(escrowId)).status;
        let milestoneStatus: MilestoneStatus;
        switch (status) {
          case "Funded":
          case "PartiallyReleased":
            milestoneStatus = "unreleased";
            break;
          case "Released":
            milestoneStatus = "released";
            break;
          case "Refunded":
            milestoneStatus = "refunded";
            break;
          case "Cancelled":
            milestoneStatus = "cancelled";
            break;
          default: {
            const _exhaustive: never = status;
            throw new Error(`Unhandled escrow status: ${String(_exhaustive)}`);
          }
        }
        return {
          index,
          amount,
          escrowId,
          status: milestoneStatus,
        } satisfies Milestone;
      }),
    );
  }

  /**
   * Read-only: the chain's clock — the latest ledger's close time — which is
   * what every deadline in the contract is compared against (issue #335).
   * Cached for {@link DEFAULT_LEDGER_TIME_CACHE_MS}; pass `{ maxAgeMs: 0 }` to
   * force a fresh read. Ledger close time lags real time by a few seconds, and
   * the contract decides whether a deadline has passed.
   */
  async getLedgerTime(options: LedgerTimeOptions = {}): Promise<LedgerTime> {
    await this.ensureNetworkVerified();
    return this.ledgerClock.get(options);
  }

  /**
   * Ledger time minus local time, in milliseconds, from the same cached read
   * as {@link getLedgerTime}. Feed it to
   * `useEscrowTimeline(escrow, { ledgerTimeOffsetMs: offset })` so a countdown
   * runs on the contract's clock. Advisory only: the contract decides.
   */
  async ledgerClockOffset(options: LedgerTimeOptions = {}): Promise<number> {
    return (await this.getLedgerTime(options)).offsetMs;
  }

  /**
   * Explains whether `release` would succeed right now, without building or
   * signing anything (issue #332): reads the escrow (and its pooled funding
   * config, when pooled) plus the ledger clock, then applies the contract's
   * `release_checks`, release-time and acceptance gates in order. `reasons[0]`
   * is the error the contract would return. Costs read-only simulations and
   * spends nothing.
   *
   * The contract stays the authority: a passing check can still fail on-chain,
   * for example if another transaction settles the escrow first.
   */
  async canRelease(params: SettlementCheckParams): Promise<SettlementCheck> {
    const inputs = await this.settlementInputs(params);
    if (inputs.settled) return { ok: false, reasons: ["NotFunded"], reason: "NotFunded" };
    return evaluateRelease(inputs.escrow, {
      caller: settlementAddress(params.caller),
      ledgerTime: inputs.ledgerTime,
      pooled: inputs.pooled,
    });
  }

  /**
   * Would `refund` succeed? The refund-side mirror of {@link canRelease}: the
   * stored payee may refund voluntarily at any time while the escrow is
   * funded, a single releaser may refund, and after `refundAfter` anyone may —
   * always to the stored `refundTo` (issue #332).
   */
  async canRefund(params: SettlementCheckParams): Promise<SettlementCheck> {
    const inputs = await this.settlementInputs(params);
    if (inputs.settled) return { ok: false, reasons: ["NotFunded"], reason: "NotFunded" };
    return evaluateRefund(inputs.escrow, {
      caller: settlementAddress(params.caller),
      ledgerTime: inputs.ledgerTime,
      pooled: inputs.pooled,
    });
  }

  /** Loads the escrow (or reports it settled) plus the inputs both preflights need. */
  private async settlementInputs(params: SettlementCheckParams): Promise<
    | { settled: true }
    | { settled: false; escrow: Escrow; pooled: PooledEscrow | undefined; ledgerTime: bigint }
  > {
    let escrow: Escrow;
    try {
      escrow = await this.getEscrow(params.escrowId);
    } catch (error) {
      // A settled escrow's record is reclaimed (docs/adr/0013); the contract
      // itself answers NotFunded for any settlement attempt.
      if (error instanceof NotFundedError) return { settled: true };
      throw error;
    }
    const pooled =
      params.pooled === undefined ? await this.pooledOrUndefined(params.escrowId) : (params.pooled ?? undefined);
    const ledgerTime = params.ledgerTime ?? (await this.getLedgerTime()).closeTime;
    return { settled: false, escrow, pooled, ledgerTime };
  }

  /** `getPooled`, mapping the contract's `NotPooled` (26) to `undefined`. */
  private async pooledOrUndefined(escrowId: bigint): Promise<PooledEscrow | undefined> {
    try {
      return await this.getPooled(escrowId);
    } catch (error) {
      const normalized = toEscrowError(error);
      if (normalized instanceof ContractError && normalized.code === NOT_POOLED_CODE) return undefined;
      throw normalized;
    }
  }

  private async latestLedger(): Promise<LatestLedger> {
    const latest = await this.rpc.getLatestLedger();
    return { sequence: latest.sequence, closeTime: latest.closeTime };
  }

  /**
   * Moves the escrow's funds to its payee. Throws if `caller` isn't the escrow's
   * `releaser`, or the escrow isn't `Funded`. Returns the transaction's hash.
   * Pass `checkPreconditions: true` to refuse a call the contract would reject
   * before simulating it (issue #332).
   */
  async release(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const caller = signerAddress(params.caller);
    if (params.checkPreconditions === true) {
      const check = await this.canRelease({ escrowId: params.escrowId, caller });
      if (!check.ok) {
        throw new EscrowPreconditionError(
          "release",
          check.reasons[0],
          `the contract would reject this release with ${check.reasons[0]}.`,
        );
      }
    }
    const client = this.contractClient(params.caller);
    const sent = await this.invoke(
      "release",
      params.escrowId,
      () => client.release({ escrow_id: params.escrowId, caller }),
      { address: caller },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Payer-side withdrawal before the payee accepts (docs/adr/0010): returns
   * the escrow's funds to its `refundTo` and marks it `Cancelled`. Only the
   * escrow's payer may call it, only while it is `Funded`, was created with
   * the acceptance gate, and the payee has not accepted. Returns the
   * transaction's hash.
   */
  async cancel(params: CancelParams): Promise<{ txHash: string }> {
    await this.ensureNetworkVerified();
    const payer = signerAddress(params.payer);
    const call: LifecycleCall = { method: "cancel", escrowId: params.escrowId, payer };
    if (params.checkPreconditions !== false) await this.checkLifecycleCall(call);
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "cancel",
      params.escrowId,
      () => client.cancel({ escrow_id: params.escrowId, payer }),
      { address: payer },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Adds `amount` to a `Funded` escrow without changing its parties or id
   * (issue #26). Only the escrow's original payer may top up; pooled
   * escrows grow through `contribute` instead and are rejected by the
   * contract (`NotSupportedForPooled`). Returns the transaction's hash.
   */
  async topUp(params: TopUpParams): Promise<{ txHash: string }> {
    const payer = signerAddress(params.payer);
    const call: LifecycleCall = { method: "top_up", escrowId: params.escrowId, payer, amount: params.amount };
    assertPositiveAmount(call);
    if (params.checkPreconditions !== false) await this.checkLifecycleCall(call);
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "top_up",
      params.escrowId,
      () => client.top_up({ escrow_id: params.escrowId, payer, amount: params.amount }),
      { address: payer },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Records the payee's acceptance on an escrow created with the
   * acceptance gate (issue #25). Once accepted, the payer can no longer
   * `cancel`. One-time and only while `Funded`. Returns the transaction's
   * hash.
   */
  async accept(params: AcceptParams): Promise<{ txHash: string }> {
    const payee = signerAddress(params.payee);
    const call: LifecycleCall = { method: "accept", escrowId: params.escrowId, payee };
    if (params.checkPreconditions !== false) await this.checkLifecycleCall(call);
    const client = this.contractClient(params.payee);
    const sent = await this.invoke(
      "accept",
      params.escrowId,
      () => client.accept({ escrow_id: params.escrowId, payee }),
      { address: payee },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Reassigns future payout rights to `newPayee` (contract `transfer_payee`,
   * issue #45). Only the escrow's current payee may call it, only while
   * `Funded`; `newPayee` must not be the payer or the contract id
   * (`InvalidNewPayee`). The contract rejects a split escrow with
   * `SplitPayeeTransferUnsupported`. If the escrow had `notifyPayee` set, it is reset
   * to `false` upon transfer so the new payee receives standard push payouts
   * without needing to implement the callback hook (issue #286).
   * Returns the transaction's hash.
   */
  async transferPayee(params: TransferPayeeParams): Promise<{ txHash: string }> {
    const currentPayee = signerAddress(params.currentPayee);
    const call: LifecycleCall = {
      method: "transfer_payee",
      escrowId: params.escrowId,
      currentPayee,
      newPayee: params.newPayee,
    };
    if (params.checkPreconditions !== false) await this.checkLifecycleCall(call);
    const client = this.contractClient(params.currentPayee);
    const sent = await this.invoke(
      "transfer_payee",
      params.escrowId,
      () =>
        client.transfer_payee({
          escrow_id: params.escrowId,
          current_payee: currentPayee,
          new_payee: params.newPayee,
        }),
      { address: currentPayee },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Step 1 of the multi-party flow: simulates `call` with `source` as the
   * transaction source and returns it as portable JSON, listing every other
   * party whose contract authorization is still needed. Pass the result to
   * each of them for `signLifecycleCall`, then to the source for
   * `submitLifecycleCall`. Nothing is signed here.
   */
  async prepareLifecycleCall(params: PrepareLifecycleParams): Promise<PreparedLifecycleCall> {
    const { call } = params;
    if (call.method === "top_up") assertPositiveAmount(call);
    await this.ensureNetworkVerified();
    if (params.checkPreconditions !== false) await this.checkLifecycleCall(call);
    const source = params.source ?? lifecycleCallSigner(call);
    const client = this.contractClientForAddress(source);
    const tx = await this.simulateWithTimeout(this.buildLifecycleCall(client, call));
    if (tx.isReadCall) {
      throw new Error(`${call.method} was simulated as a read call; no transaction was assembled.`);
    }
    const latestLedger = await this.rpc.getLatestLedger();
    return {
      method: call.method,
      transaction: tx.toJSON(),
      source,
      pendingSigners: tx.needsNonInvokerSigningBy(),
      expiresAtLedger: latestLedger.sequence + (params.ttlLedgers ?? PREPARED_AUTH_TTL_LEDGERS),
    };
  }

  /**
   * Step 2: signs `signer`'s contract auth entry in a prepared call and
   * returns the updated call with `signer` removed from `pendingSigners`.
   * Safe to run in a separate process from `prepareLifecycleCall`; the
   * signer never sees or signs the envelope.
   */
  async signLifecycleCall(
    prepared: PreparedLifecycleCall,
    signer: EscrowSigner,
  ): Promise<PreparedLifecycleCall> {
    const address = signerAddress(signer);
    if (!prepared.pendingSigners.includes(address)) {
      throw new Error(`${address} has no pending authorization in this ${prepared.method} call.`);
    }
    const client = this.contractClientForAddress(prepared.source);
    const tx = client.txFromJSON<Result<void>>(prepared.transaction);
    await tx.signAuthEntries({
      signAuthEntry: contractSigner(signer, this.networkPassphrase),
      expiration: prepared.expiresAtLedger,
    });
    return {
      ...prepared,
      transaction: tx.toJSON(),
      pendingSigners: tx.needsNonInvokerSigningBy(),
    };
  }

  /**
   * Step 3: the source signs the envelope and submits. Refuses to submit
   * while any party's authorization is still missing, or when `expectedMethod`
   * does not match, so a call meant for one function cannot be passed off as
   * another. Returns the transaction's hash.
   */
  async submitLifecycleCall(
    prepared: PreparedLifecycleCall,
    source: EscrowSigner,
    expectedMethod?: LifecycleMethod,
  ): Promise<{ txHash: string }> {
    let method: unknown;
    try {
      method = (JSON.parse(prepared.transaction) as { method?: unknown }).method;
    } catch (error) {
      throw new TypeError(`Prepared call is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (method !== prepared.method || (expectedMethod && method !== expectedMethod)) {
      throw new TypeError(
        `Prepared call is for ${String(method) || "an unknown method"}, not ${expectedMethod ?? prepared.method}.`
      );
    }
    if (signerAddress(source) !== prepared.source) {
      throw new Error(`Prepared call must be submitted by its source ${prepared.source}.`);
    }
    await this.ensureNetworkVerified();
    const client = this.contractClient(source);
    const tx = client.txFromJSON<Result<void>>(prepared.transaction);
    const missing = tx.needsNonInvokerSigningBy();
    if (missing.length > 0) {
      throw new Error(`Still waiting for authorization from: ${missing.join(", ")}.`);
    }
    const sent = assertTransactionSucceeded(await tx.signAndSend());
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /** A contract client that simulates as `address` without being able to sign. */
  private contractClientForAddress(address: string): EscrowContractClient {
    return new EscrowContractClient({
      contractId: this.contractId,
      rpcUrl: this.rpcUrl,
      networkPassphrase: this.networkPassphrase,
      allowHttp: this.allowHttp,
      publicKey: address,
    });
  }

  private buildLifecycleCall(
    client: EscrowContractClient,
    call: LifecycleCall,
  ): Promise<AssembledTransaction<Result<void>>> {
    switch (call.method) {
      case "top_up":
        return client.top_up({ escrow_id: call.escrowId, payer: call.payer, amount: call.amount });
      case "accept":
        return client.accept({ escrow_id: call.escrowId, payee: call.payee });
      case "cancel":
        return client.cancel({ escrow_id: call.escrowId, payer: call.payer });
      case "transfer_payee":
        return client.transfer_payee({
          escrow_id: call.escrowId,
          current_payee: call.currentPayee,
          new_payee: call.newPayee,
        });
      case "extend_refund_after":
        return client.extend_refund_after({
          escrow_id: call.escrowId,
          new_deadline: call.newDeadline,
        });
    }
  }

  /**
   * Client-side precondition check: reads the escrow once and throws
   * `EscrowPreconditionError` for anything the contract would certainly
   * reject. Rules mirror `contracts/escrow/src/lib.rs`.
   */
  private async checkLifecycleCall(call: LifecycleCall): Promise<void> {
    const fail = (code: EscrowPreconditionCode, message: string): never => {
      throw new EscrowPreconditionError(call.method, code, message);
    };
    let escrow: Escrow;
    try {
      escrow = await this.getEscrow(call.escrowId);
    } catch (error) {
      // Settling reclaims an escrow's record, so `get_escrow` answers
      // `NotFound`, but the status key survives. The lifecycle call itself
      // returns `NotFunded` in that case (contract `load`), so report the same.
      if (error instanceof NotFoundError) {
        const status = await this.getStatus(call.escrowId).catch(() => undefined);
        if (status !== undefined) {
          fail("NotFunded", `escrow ${call.escrowId} is ${status}, not Funded.`);
        }
      }
      throw error;
    }
    if (call.method === "extend_refund_after") {
      // Same order as contracts/escrow/src/refund_extension.rs: status,
      // deadline rules, threshold, then both signatures.
      if (escrow.status !== "Funded") {
        return fail("NotFunded", `escrow ${call.escrowId} is ${escrow.status}, not Funded.`);
      }
      const currentDeadline = escrow.refundAfter;
      if (currentDeadline === undefined) {
        return fail("InvalidRefundExtension", "the escrow has no refund deadline to extend.");
      }
      if (call.newDeadline <= currentDeadline) {
        return fail(
          "InvalidRefundExtension",
          `newDeadline (${call.newDeadline}) must be later than the current refundAfter (${currentDeadline}).`,
        );
      }
      const now = (await this.getLedgerTime()).closeTime;
      if (now >= currentDeadline) {
        return fail("InvalidRefundExtension", `refundAfter (${currentDeadline}) has already passed.`);
      }
      if (escrow.threshold !== 1) {
        return fail("ThresholdNotMet", "only a single-releaser escrow can extend its refund deadline.");
      }
      if (call.payer !== escrow.payer) {
        return fail("Unauthorized", "only the escrow's payer can call extend_refund_after.");
      }
      const releaser = escrow.releasers[0];
      if (releaser === undefined || (releaser !== escrow.payer && call.releaser !== releaser)) {
        return fail("Unauthorized", "only the escrow's releaser can call extend_refund_after.");
      }
      return;
    }
    // Same order as the contract, so the error matches what it would return.
    const [party, expected] =
      call.method === "accept" || call.method === "transfer_payee"
        ? ["payee", escrow.payee] as const
        : ["payer", escrow.payer] as const;
    if (lifecycleCallSigner(call) !== expected) {
      fail("Unauthorized", `only the escrow's ${party} can call ${call.method}.`);
    }
    if (escrow.status !== "Funded") {
      fail("NotFunded", `escrow ${call.escrowId} is ${escrow.status}, not Funded.`);
    }
    if (call.method === "top_up") return;
    if (call.method === "transfer_payee") {
      if (call.newPayee === escrow.payer || call.newPayee === this.contractId) {
        fail(
          "InvalidNewPayee",
          "newPayee must not be the payer or the contract id.",
        );
      }
      return;
    }
    if (!escrow.requiresAcceptance) {
      fail("AcceptanceNotConfigured", "the escrow was created without the acceptance gate.");
    }
    if (escrow.acceptedAt !== undefined) fail("AlreadyAccepted", "the payee has already accepted.");
  }

  /**
   * Records a recurring funding schedule (contract `create_schedule`, issue
   * #115 / ADR 0015; SDK issue #468). Nothing is funded here: grant the escrow
   * contract an allowance with {@link approveScheduleAllowance} (or the
   * token's own `approve`), then a keeper calls {@link fundNext} each period.
   * Returns the new schedule's id and the transaction's hash.
   *
   * Validated before any transaction is built (`ScheduleParamsError`, named
   * after the contract error), in `create_schedule`'s order: `amount > 0`
   * (`InvalidAmount`), `periodSeconds > 0` and `totalPeriods > 0`
   * (`InvalidSchedule`), `conditionRef` ≤ 64 UTF-8 bytes
   * (`ConditionRefTooLong`), and the token allowlist when this client has
   * already read it via `getAllowedTokens` (`DisallowedToken`). It also runs
   * the creation rules the contract only applies when `fund_next` creates the
   * first period escrow, so a misconfigured schedule fails now rather than
   * at its first funding: `payee` is not the contract (`InvalidPayeeList`),
   * `releaser` is not the contract (`InvalidReleaser`), the payer — every
   * period's refund destination — is not the contract (`InvalidRefundTo`),
   * `refundAfterSeconds` is positive when given (`InvalidRefundAfter`), and
   * the last `nextDue` fits in a `u64` (`Overflow`). The pause flag is left to
   * the contract (`Paused`).
   */
  async createSchedule(params: CreateScheduleParams): Promise<{ scheduleId: bigint; txHash: string }> {
    this.validateSchedule(params);
    const payer = signerAddress(params.payer);
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "create_schedule",
      undefined,
      () =>
        client.create_schedule({
          payer,
          payee: params.payee,
          token: params.token,
          amount: params.amount,
          condition_ref: params.conditionRef,
          releaser: params.releaser,
          refund_after_seconds: params.refundAfterSeconds,
          period_seconds: params.periodSeconds,
          total_periods: params.totalPeriods,
          first_due: params.firstDue,
        }),
      { address: payer },
    );
    return { scheduleId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /** Client-side mirror of `create_schedule` plus the `fund_next`-time creation rules. */
  private validateSchedule(params: CreateScheduleParams): void {
    const fail = (contractError: string, message: string): never => {
      throw new ScheduleParamsError(contractError, message);
    };
    const u64 = (name: string, value: bigint): void => {
      if (value < 0n || value > U64_MAX) fail("InvalidSchedule", `${name} must fit in a u64, got ${value}.`);
    };
    // create_schedule, in order (Paused is the contract's call).
    if (params.amount <= 0n) fail("InvalidAmount", `amount must be a positive raw amount, got ${params.amount}.`);
    u64("periodSeconds", params.periodSeconds);
    u64("firstDue", params.firstDue);
    if (!Number.isInteger(params.totalPeriods) || params.totalPeriods < 0 || params.totalPeriods > U32_MAX) {
      fail("InvalidSchedule", `totalPeriods must be a whole number that fits in a u32, got ${params.totalPeriods}.`);
    }
    if (params.periodSeconds === 0n || params.totalPeriods === 0) {
      fail("InvalidSchedule", "periodSeconds and totalPeriods must both be positive.");
    }
    const conditionRefBytes = utf8ByteLength(params.conditionRef);
    if (conditionRefBytes > MAX_CONDITION_REF_LENGTH) {
      fail("ConditionRefTooLong", `conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} UTF-8 bytes, got ${conditionRefBytes}.`);
    }
    if (this.knownAllowedTokens && this.knownAllowedTokens.length > 0 && !this.knownAllowedTokens.includes(params.token)) {
      fail("DisallowedToken", `token ${params.token} is not on this deployment's allowlist.`);
    }
    // Rules create_escrow_with_payees_inner applies when fund_next creates a
    // period escrow (single payee, single releaser, refund_to = payer, no fee).
    if (params.payee === this.contractId) fail("InvalidPayeeList", "payee must not be the escrow contract's own address.");
    if (params.refundAfterSeconds !== undefined) {
      u64("refundAfterSeconds", params.refundAfterSeconds);
      if (params.refundAfterSeconds === 0n) {
        fail("InvalidRefundAfter", "refundAfterSeconds must be positive: each period's refundAfter is its funding time plus this window, and must be in the future.");
      }
    }
    if (params.releaser === this.contractId) fail("InvalidReleaser", "releaser must not be the escrow contract's own address.");
    if (signerAddress(params.payer) === this.contractId) {
      fail("InvalidRefundTo", "payer (every period's refund destination) must not be the escrow contract's own address.");
    }
    // fund_next advances next_due by period_seconds after every period,
    // including the last; an overflow there would abort that funding.
    if (params.firstDue + params.periodSeconds * BigInt(params.totalPeriods) > U64_MAX) {
      fail("Overflow", "firstDue + periodSeconds × totalPeriods must fit in a u64.");
    }
  }

  /**
   * Read-only: a recurring schedule's stored record (contract `get_schedule`).
   * Feed it to {@link scheduleState} with `(await getLedgerTime()).closeTime`
   * to see whether a period is due, and to {@link scheduleAllowanceNeeded}
   * for the allowance it still needs. Throws `NotFoundError` for an unknown id.
   */
  async getSchedule(scheduleId: bigint): Promise<RecurringSchedule> {
    await this.ensureNetworkVerified();
    const client = this.contractClient();
    let data: GeneratedRecurringSchedule;
    try {
      const tx = await tracePhase(
        this.instrumentation,
        "simulate",
        this.spanAttributesIfEnabled("get_schedule"),
        () => client.get_schedule({ schedule_id: scheduleId }),
      );
      data = tx.result.unwrap();
    } catch (error) {
      throw toEscrowError(error);
    }
    return {
      payer: data.payer,
      payee: data.payee,
      token: data.token,
      amount: data.amount,
      conditionRef: data.condition_ref,
      releaser: data.releaser,
      refundAfterSeconds: data.refund_after_seconds ?? undefined,
      periodSeconds: data.period_seconds,
      totalPeriods: data.total_periods,
      periodsFunded: data.periods_funded,
      nextDue: data.next_due,
      cancelled: data.cancelled,
    };
  }

  /**
   * Funds the next due period of a schedule (contract `fund_next`) and returns
   * the new period escrow's id. Anyone may call it: `source` only pays the
   * fee, and the payer's allowance to the escrow contract is the
   * authorization, so no payer signature is needed.
   *
   * Exactly one period is funded per call. A late keeper leaves the next
   * period due immediately (`nextDue` advances by one `periodSeconds`), so
   * check {@link scheduleState} again and call once more. The period escrow's
   * `refundAfter` is the funding ledger time plus `refundAfterSeconds`.
   *
   * Typed failures: `ScheduleTooEarlyError`, `ScheduleCompleteError`,
   * `ScheduleCancelledError`, `AllowanceExhaustedError` (allowance too small
   * or expired: the payer must re-`approve`), `PausedError` (the contract is
   * paused; not transient, so don't retry until it is unpaused) and
   * `NotFoundError`. The SDK never retries any of them.
   */
  async fundNext(scheduleId: bigint, options: FundNextOptions): Promise<{ escrowId: bigint; txHash: string }> {
    const client = this.contractClient(options.source);
    const sent = await this.invoke(
      "fund_next",
      undefined,
      () => client.fund_next({ schedule_id: scheduleId }),
      { address: signerAddress(options.source) },
    );
    return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Cancels a schedule (contract `cancel_schedule`). Only the schedule's payer,
   * who signs. Period escrows already funded are independent and unaffected.
   * The allowance is not touched: shrink or revoke it with
   * {@link approveScheduleAllowance} if no other schedule needs it.
   * Fails with `UnauthorizedError`, `ScheduleCancelledError` or
   * `NotFoundError`. Returns the transaction's hash.
   */
  async cancelSchedule(params: CancelScheduleParams): Promise<{ txHash: string }> {
    const payer = signerAddress(params.payer);
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "cancel_schedule",
      undefined,
      () => client.cancel_schedule({ schedule_id: params.scheduleId, payer }),
      { address: payer },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Grants the escrow contract a SEP-41 allowance over the payer's `token`
   * by calling the token's `approve(from = payer, spender = this escrow
   * contract, amount, expiration_ledger)`. `fund_next` pulls each period with
   * `transfer_from` under this allowance; if it is too small or has expired,
   * funding fails with `AllowanceExhausted` and the payee's period doesn't
   * arrive.
   *
   * **The allowance is per payer and per contract (and token), not per
   * schedule**: every schedule this payer has on this escrow contract in this
   * token draws on it, and `approve` replaces the previous value rather than
   * adding to it. Size `amount` as the sum of {@link scheduleAllowanceNeeded}
   * over all of them, and pick `expirationLedger` with
   * {@link scheduleAllowanceExpirationLedger}. Returns the transaction's hash.
   */
  async approveScheduleAllowance(params: ApproveScheduleAllowanceParams): Promise<{ txHash: string }> {
    if (params.amount < 0n) throw new RangeError(`amount must not be negative, got ${params.amount}.`);
    if (!Number.isInteger(params.expirationLedger) || params.expirationLedger < 0 || params.expirationLedger > U32_MAX) {
      throw new RangeError(`expirationLedger must be a ledger sequence (u32), got ${params.expirationLedger}.`);
    }
    const payer = signerAddress(params.payer);
    const sent = await this.invoke(
      "approve",
      undefined,
      () =>
        AssembledTransaction.build<null>({
          contractId: params.token,
          method: "approve",
          args: [
            new Address(payer).toScVal(),
            new Address(this.contractId).toScVal(),
            nativeToScVal(params.amount, { type: "i128" }),
            nativeToScVal(params.expirationLedger, { type: "u32" }),
          ],
          parseResultXdr: () => null,
          rpcUrl: this.rpcUrl,
          networkPassphrase: this.networkPassphrase,
          allowHttp: this.allowHttp,
          publicKey: payer,
          signTransaction: contractSigner(params.payer, this.networkPassphrase),
        }),
      { address: payer },
    );
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Creates a pooled escrow whose fully funded amount can be released only
   * with `threshold` approvals from `releasers`. Creation moves no tokens;
   * contributors fund the pool with `contribute`. `fundingDeadline` must be
   * later than the latest ledger close time. Returns the new escrow id and
   * transaction hash.
   */
  async createPooledQuorumEscrow(
    params: CreatePooledQuorumEscrowParams,
  ): Promise<{ escrowId: bigint; txHash: string }> {
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new ContractError(
        7,
        `ConditionRefTooLong (error 7): conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} bytes, got ${utf8ByteLength(params.conditionRef)}`,
      );
    }
    const releaserFailure = releaserSetFailure(params.releasers, params.threshold);
    if (releaserFailure) {
      throw new ContractError(
        releaserFailure.code,
        `${releaserFailure.name} (error ${releaserFailure.code}): ${releaserFailure.message}`,
      );
    }
    if (params.fundingTarget <= 0n) {
      throw new ContractError(
        2,
        `InvalidAmount (error 2): fundingTarget must be a positive raw amount, got ${params.fundingTarget}`,
      );
    }
    const ledgerTime = await this.getLedgerTime({ maxAgeMs: 0 });
    if (params.fundingDeadline <= ledgerTime.closeTime) {
      throw new ContractError(
        34,
        `InvalidFundingDeadline (error 34): fundingDeadline must be later than the latest ledger close time (${ledgerTime.closeTime}), got ${params.fundingDeadline}`,
      );
    }

    const createArgs = {
      creator: signerAddress(params.creator),
      payee: params.payee,
      token: params.token,
      funding_target: params.fundingTarget,
      condition_ref: params.conditionRef,
      releasers: params.releasers,
      threshold: params.threshold,
      funding_deadline: params.fundingDeadline,
    };
    const client = this.contractClient(params.creator);
    const sent = await this.invoke(
      "create_pooled_quorum_escrow",
      undefined,
      () => client.create_pooled_quorum_escrow(createArgs),
      { address: createArgs.creator },
    );
    return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Creates a pooled escrow (issue #113, docs/adr/0011): one agreement
   * that many payers fund with `contribute`. Creation moves no tokens —
   * the pool starts at 0 and grows to `fundingTarget`. Release becomes
   * possible only at exactly the target; if `fundingDeadline` passes
   * first, the round failed and each contributor pulls their own record
   * back with `claimRefund`. Returns the new escrow id and tx hash.
   */
  async createPooledEscrow(
    params: CreatePooledEscrowParams
  ): Promise<{ escrowId: bigint; txHash: string }> {
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new Error(
        `conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} bytes, got ${utf8ByteLength(params.conditionRef)}`
      );
    }
    if (params.fundingTarget <= 0n) {
      throw new Error(
        `InvalidAmount (error 2): fundingTarget must be a positive raw amount, got ${params.fundingTarget}`
      );
    }
    if (params.fundingDeadline <= 0n) {
      throw new Error(
        `InvalidFundingDeadline (error 34): fundingDeadline must be a positive unix timestamp in seconds, got ${params.fundingDeadline}`
      );
    }
    if (params.releaseDeadline !== undefined && params.releaseDeadline <= params.fundingDeadline) {
      throw new Error(
        `InvalidReleaseDeadline: releaseDeadline (${params.releaseDeadline}) must be strictly after fundingDeadline (${params.fundingDeadline}).`
      );
    }
    const client = this.contractClient(params.creator);
    const createArgs = {
      creator: signerAddress(params.creator),
      payee: params.payee,
      token: params.token,
      funding_target: params.fundingTarget,
      condition_ref: params.conditionRef,
      releaser: params.releaser,
      funding_deadline: params.fundingDeadline,
    };
    const releaseDeadline = params.releaseDeadline;
    const sent = await this.invoke(
      releaseDeadline === undefined ? "create_pooled_escrow" : "create_pooled_release_deadline",
      undefined,
      () =>
        releaseDeadline === undefined
          ? client.create_pooled_escrow(createArgs)
          : client.create_pooled_release_deadline({ ...createArgs, release_deadline: releaseDeadline }),
      { address: createArgs.creator },
    );
    return { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Contributes `amount` to a pooled escrow from `payer` (docs/adr/0011).
   * Accepted only before the funding deadline and only while the pool
   * stays at or under its target; the contract verifies the received
   * amount with a balance-delta check and records it against `payer`,
   * accumulating across repeat contributions. Returns the tx hash.
   */
  async contribute(params: ContributeParams): Promise<{ txHash: string }> {
    if (params.amount <= 0n) {
      throw new Error(`amount must be a positive raw amount, got ${params.amount}`);
    }
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "contribute",
      params.escrowId,
      () =>
        client.contribute({
          escrow_id: params.escrowId,
          payer: signerAddress(params.payer),
          amount: params.amount,
        }),
      { address: signerAddress(params.payer) },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Pull-based refund of a failed funding round (docs/adr/0011): pays
   * `contributor` exactly their recorded amount, once. Only available
   * after the funding deadline passed below the target, and never after
   * a release. The contributor signs their own claim; anyone else's
   * claim of this record is impossible. Returns the tx hash.
   */
  async claimRefund(params: ClaimRefundParams): Promise<{ txHash: string }> {
    const client = this.contractClient(params.contributor);
    const sent = await this.invoke(
      "claim_refund",
      params.escrowId,
      () =>
        client.claim_refund({
          escrow_id: params.escrowId,
          contributor: signerAddress(params.contributor),
        }),
      { address: signerAddress(params.contributor) },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Read-only: combines `getEscrow`, `getPooled`, and `getLedgerTime` (not the
   * local clock) to report whether a pooled escrow is `"open"`, `"funded"`,
   * `"failed"`, or `"released"`, along with `remaining` and `deadline`.
   */
  async getPooledPhase(escrowId: bigint): Promise<PooledPhaseInfo> {
    const [escrow, pooled, ledgerTime] = await Promise.all([
      this.getEscrow(escrowId),
      this.getPooled(escrowId),
      this.getLedgerTime(),
    ]);
    return pooledPhase(escrow, pooled, ledgerTime.closeTime);
  }

  /**
   * Read-only: a pooled escrow's immutable funding config. Combine with
   * `getEscrow().amount` and the current ledger time to classify the
   * round: `amount === fundingTarget` succeeded (releasable at any time);
   * `now >= fundingDeadline && amount < fundingTarget` failed
   * (`claimRefund` is open). A failed round still reads `"Funded"` from
   * `getStatus` — status describes settlement, not funding. Throws
   * `NotPooled` (error 26) on a non-pooled or unknown id.
   */
  async getPooled(escrowId: bigint): Promise<PooledEscrow> {
    await this.ensureNetworkVerified();
    const client = this.contractClient();
    const tx = await tracePhase(
      this.instrumentation,
      "simulate",
      this.spanAttributesIfEnabled("get_pooled", escrowId),
      () => client.get_pooled({ escrow_id: escrowId }),
    );
    let data: GeneratedPooledData;
    try {
      data = tx.result.unwrap();
    } catch (error) {
      // A deployment that predates `release_deadline` (issue #288) returns a
      // two-field map the positional decoder can't read; decode it by name.
      const retval = tx.simulationData?.result?.retval;
      if (retval?.switch().name !== "scvMap") throw error;
      const fields = scValToNative(retval) as Record<string, unknown>;
      return {
        fundingTarget: BigInt(fields.funding_target as bigint),
        fundingDeadline: BigInt(fields.funding_deadline as bigint),
        releaseDeadline: fields.release_deadline == null ? undefined : BigInt(fields.release_deadline as bigint),
      };
    }
    return {
      fundingTarget: data.funding_target,
      fundingDeadline: data.funding_deadline,
      releaseDeadline: data.release_deadline ?? undefined,
    };
  }

  /**
   * Gives an empty failed pooled round its terminal `Refunded` status
   * (contract `close_failed_round`, issue #289). Permissionless: `source`
   * only pays the fee. Preconditions, in the contract's order: the escrow is
   * pooled and still `Funded`; its `fundingDeadline` has passed (else
   * `RefundNotOpen`); the target was not reached (else
   * `FundingTargetReached`); and **nothing was contributed** (else
   * `RefundNotOpen`). A round with contributions is not stuck: it closes on
   * its last contributor's `claimRefund`, so `RefundNotOpen` there is
   * expected, not a bug. Returns the transaction's hash.
   */
  async closeFailedRound(escrowId: bigint, options: CloseFailedRoundOptions): Promise<{ txHash: string }> {
    const client = this.contractClient(options.source);
    const sent = await this.invoke(
      "close_failed_round",
      escrowId,
      () => client.close_failed_round({ escrow_id: escrowId }),
      { address: signerAddress(options.source) },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Read-only: one contributor's record on a pooled escrow — the exact
   * amount they can claim from a failed round and whether it is already
   * claimed. `undefined` means the address never contributed. Throws
   * `NotFound` (1) on an unknown id, `NotPooled` (26) on a non-pooled one.
   */
  async getContribution(
    escrowId: bigint,
    contributor: string
  ): Promise<ContributionRecord | undefined> {
    await this.ensureNetworkVerified();
    const client = this.contractClient();
    const tx = await tracePhase(
      this.instrumentation,
      "simulate",
      this.spanAttributesIfEnabled("get_contribution", escrowId, contributor),
      () => client.get_contribution({ escrow_id: escrowId, contributor }),
    );
    const record: GeneratedContribution | undefined = tx.result.unwrap();
    if (record == null) return undefined;
    return { amount: record.amount, refunded: record.refunded };
  }

  /**
   * Read-only solvency check for one token (issue #39): the contract's
   * balance of `token` and its total outstanding liability in it (the sum
   * of `amount` over every `Funded` escrow, maintained on-chain in the
   * same invocation as each state change). `solvent` is false only when
   * the contract holds less than it owes, e.g. after an issuer clawback
   * (threat model T5). A token never used reports zero liabilities.
   */
  async getSolvency(token: string): Promise<SolvencyReport> {
    const client = this.contractClient();
    const tx = await tracePhase(
      this.instrumentation,
      "simulate",
      this.spanAttributesIfEnabled("solvency"),
      () => client.solvency({ token }),
    );
    const [balance, liabilities] = tx.result;
    return { balance, liabilities, solvent: balance >= liabilities };
  }

  /**
   * Returns the escrow's funds to its `refundTo` (the payer unless a
   * sponsored escrow set another destination, docs/adr/0009). Normally `caller` must be
   * the escrow's `releaser`; once `refundAfter` has passed, anyone may
   * call it — still only back to the payer (docs/adr/0004). Returns the
   * transaction's hash.
   */
  async refund(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const caller = signerAddress(params.caller);
    if (params.checkPreconditions === true) {
      const check = await this.canRefund({ escrowId: params.escrowId, caller });
      if (!check.ok) {
        throw new EscrowPreconditionError(
          "refund",
          check.reasons[0],
          `the contract would reject this refund with ${check.reasons[0]}.`,
        );
      }
    }
    const client = this.contractClient(params.caller);
    const sent = await this.invoke(
      "refund",
      params.escrowId,
      () => client.refund({ escrow_id: params.escrowId, caller }),
      { address: caller },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Blocks **new deposits** — `createEscrow`, its variants and any future
   * deposit path — until `unpause` is called (docs/adr/0011). Only the
   * custodian fixed at deployment may call it, and it must sign.
   *
   * Deliberately cannot touch money already escrowed: `release`,
   * `refund` and the timeout refund never read the flag, so a pause can
   * stop new exposure but never lock existing funds. Returns the
   * transaction's hash.
   */
  async pause(caller: EscrowSigner): Promise<{ txHash: string }> {
    const client = this.contractClient(caller);
    const sent = await this.invoke(
      "pause",
      undefined,
      () => client.pause({ caller: signerAddress(caller) }),
      { address: signerAddress(caller) },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Re-opens new deposits after a pause (docs/adr/0011). Same authority as
   * `pause` — only the deploy-time custodian, which must sign. Returns the
   * transaction's hash.
   */
  async unpause(caller: EscrowSigner): Promise<{ txHash: string }> {
    const client = this.contractClient(caller);
    const sent = await this.invoke(
      "unpause",
      undefined,
      () => client.unpause({ caller: signerAddress(caller) }),
      { address: signerAddress(caller) },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /** Read-only: is the emergency pause currently blocking new deposits? */
  async isPaused(): Promise<boolean> {
    const client = this.contractClient();
    const tx = await tracePhase(
      this.instrumentation,
      "simulate",
      this.spanAttributesIfEnabled("is_paused"),
      () => client.is_paused(),
    );
    return tx.result;
  }

  /**
   * Read-only: the custodian address that may `pause`/`unpause`, so an
   * integrator can verify who holds the role without trusting docs
   * (docs/adr/0011). `undefined` only for an instance deployed without a
   * constructor, which this contract's WASM does not allow.
   */
  async getPauseAdmin(): Promise<string | undefined> {
    const client = this.contractClient();
    const tx = await tracePhase(
      this.instrumentation,
      "simulate",
      this.spanAttributesIfEnabled("get_pause_admin"),
      () => client.get_pause_admin(),
    );
    return tx.result ?? undefined;
  }

  /** The contract's limit on items per batched call (docs/adr/0005). */
  get maxBatchSize(): number {
    return MAX_BATCH_SIZE;
  }

  /**
   * Creates several escrows, chunked to the contract's max batch size and
   * mapped back to the caller's input order. Each item goes through the
   * normal single-escrow `create_escrow` path, so validation, auth and
   * events are identical to `createEscrow`.
   *
   * A failure never stops later chunks: every item is attempted, then a
   * `BatchPartialFailureError` carrying all per-item results is thrown if
   * any failed. Retry with `{ resumeFrom: error.results }` to send only the
   * failures.
   */
  async createEscrows(
    items: BatchCreateItem[],
    options: BatchOptions<BatchCreateItem> = {},
  ): Promise<BatchItemResult<BatchCreateItem>[]> {
    const results = this.batchResults(items, options.resumeFrom);
    const chunkSize = this.resolveChunkSize(options.chunkSize);

    if (options.mode === "onchain") {
      await this.ensureNetworkVerified();
      const byPayer = new Map<string, { signer: BatchCreateItem["payer"]; indices: number[] }>();
      const fallbackIndices: number[] = [];

      for (let index = 0; index < items.length; index++) {
        if (results[index].ok) continue;
        const item = items[index];
        const payerAddr = signerAddress(item.payer);
        const canUseCreateEscrows =
          item.releaser !== undefined &&
          item.feeBps === undefined &&
          item.feeRecipient === undefined &&
          (item.refundTo === undefined || item.refundTo === payerAddr) &&
          item.notifyPayee !== true;

        if (!canUseCreateEscrows) {
          fallbackIndices.push(index);
          continue;
        }
        let group = byPayer.get(payerAddr);
        if (!group) {
          group = { signer: item.payer, indices: [] };
          byPayer.set(payerAddr, group);
        }
        group.indices.push(index);
      }

      for (const index of fallbackIndices) {
        try {
          const created = await this.createEscrow(items[index]);
          results[index] = { index, item: items[index], ok: true, skipped: false, ...created };
        } catch (error) {
          results[index] = {
            index,
            item: items[index],
            ok: false,
            skipped: false,
            error: batchErrorMessage(error),
          };
        }
      }

      for (const [payerAddr, { signer, indices }] of byPayer) {
        const client = this.contractClient(signer);
        for (let start = 0; start < indices.length; start += chunkSize) {
          const chunkIndices = indices.slice(start, start + chunkSize);
          const chunkItems = chunkIndices.map((idx) => {
            const item = items[idx];
            return {
              payee: item.payee,
              token: item.token,
              amount: item.amount,
              condition_ref: item.conditionRef,
              releaser: item.releaser!,
              refund_after: item.refundAfter,
              release_not_before: item.releaseNotBefore,
              requires_acceptance: item.requiresAcceptance ?? false,
            };
          });
          try {
            const tx = await client.create_escrows({ payer: payerAddr, items: chunkItems });
            const sent = assertTransactionSucceeded(await tx.signAndSend());
            const ids = tx.result.unwrap();
            const txHash = sent.sendTransactionResponse?.hash ?? "";
            for (let i = 0; i < chunkIndices.length; i++) {
              const idx = chunkIndices[i];
              results[idx] = {
                index: idx,
                item: items[idx],
                ok: true,
                skipped: false,
                escrowId: ids[i],
                txHash,
              };
            }
          } catch (error) {
            const message = batchErrorMessage(error);
            for (const idx of chunkIndices) {
              results[idx] = {
                index: idx,
                item: items[idx],
                ok: false,
                skipped: false,
                error: message,
              };
            }
          }
        }
      }

      this.throwOnBatchFailure(results);
      return results;
    }

    for (let start = 0; start < items.length; start += chunkSize) {
      const end = Math.min(start + chunkSize, items.length);
      for (let index = start; index < end; index++) {
        if (results[index].ok) continue;
        try {
          const created = await this.createEscrow(items[index]);
          results[index] = { index, item: items[index], ok: true, skipped: false, ...created };
        } catch (error) {
          results[index] = {
            index,
            item: items[index],
            ok: false,
            skipped: false,
            error: batchErrorMessage(error),
          };
        }
      }
    }

    this.throwOnBatchFailure(results);
    return results;
  }

  /**
   * Settles several escrows (`release` or `refund`), chunked to the
   * contract's max batch size and mapped back to the caller's input order.
   * Each operation goes through the existing single-op `release`/`refund`
   * path, so auth and state rules are unchanged — and each one is its own
   * transaction, never one contract `settle_many` invocation.
   *
   * That per-op transaction boundary is what keeps a hostile payee callback
   * (`notifyPayee`) from blocking the rest: a failing `on_escrow_released`
   * after the payout aborts only that release, which surfaces as one failed
   * result (`CallbackFailed`) while the other ops settle (issue #367,
   * docs/adr/0012). Refund ops never invoke the callback.
   *
   * Callers that build the contract's `settle_many` call themselves must
   * isolate `notifyPayee` release ops into single-op batches for the same
   * reason.
   *
   * `{ mode: "onchain" }` (opt-in) instead sends up to `MAX_SETTLE_OPS` ops
   * per caller as one contract `settle_many` call, reporting the contract's
   * per-op results. A failing payee callback reverts that whole call, so a
   * chunk that reverts is retried one transaction per op: the hostile
   * payee's release still fails alone, at the cost of the extra
   * transactions. Ops in such a chunk that had already landed (e.g. after a
   * lost response) report `NotFunded` on the retry rather than settling
   * twice.
   *
   * A failure never stops later chunks: every operation is attempted, then
   * a `BatchPartialFailureError` carrying all per-op results is thrown if
   * any failed. Retry with `{ resumeFrom: error.results }` to send only the
   * failures — already settled escrows are then skipped, never re-sent.
   */
  async settleMany(
    ops: BatchSettleOperation[],
    options: BatchOptions<BatchSettleOperation> = {},
  ): Promise<BatchItemResult<BatchSettleOperation>[]> {
    const results = this.batchResults(ops, options.resumeFrom);

    if (options.mode === "onchain") {
      await this.ensureNetworkVerified();
      const chunkSize = Math.min(this.resolveChunkSize(options.chunkSize), MAX_SETTLE_OPS);
      const byCaller = new Map<string, { signer: BatchSettleOperation["caller"]; indices: number[] }>();

      for (let index = 0; index < ops.length; index++) {
        if (results[index].ok) continue;
        const op = ops[index];
        const callerAddr = signerAddress(op.caller);
        let group = byCaller.get(callerAddr);
        if (!group) {
          group = { signer: op.caller, indices: [] };
          byCaller.set(callerAddr, group);
        }
        group.indices.push(index);
      }

      for (const [callerAddr, { signer, indices }] of byCaller) {
        const client = this.contractClient(signer);
        for (let start = 0; start < indices.length; start += chunkSize) {
          const chunkIndices = indices.slice(start, start + chunkSize);
          const chunkOps = chunkIndices.map((idx) => {
            const op = ops[idx];
            return [
              op.escrowId,
              { tag: op.kind === "release" ? "Release" : "Refund", values: undefined },
            ] as const;
          });
          try {
            const tx = await client.settle_many({ caller: callerAddr, ops: chunkOps });
            const sent = assertTransactionSucceeded(await tx.signAndSend());
            const outcomes = tx.result.unwrap();
            const txHash = sent.sendTransactionResponse?.hash ?? "";
            for (let i = 0; i < chunkIndices.length; i++) {
              const idx = chunkIndices[i];
              const outcome = outcomes[i];
              if (outcome && outcome.isOk()) {
                results[idx] = {
                  index: idx,
                  item: ops[idx],
                  ok: true,
                  skipped: false,
                  txHash,
                };
              } else {
                const err = outcome ? outcome.unwrapErr() : new Error("missing settle_many outcome");
                results[idx] = {
                  index: idx,
                  item: ops[idx],
                  ok: false,
                  skipped: false,
                  error: batchErrorMessage(err),
                };
              }
            }
          } catch {
            // The whole settle_many invocation reverted. A failing opted-in
            // payee callback (or token transfer) aborts every op in the chunk
            // (issue #367, docs/adr/0012), so retry this chunk one
            // transaction per op: a hostile payee can then only fail its own
            // release. Ops that did land (e.g. on a lost response) answer
            // NotFunded on the retry, so nothing is settled twice.
            for (const idx of chunkIndices) {
              results[idx] = await this.settleOne(idx, ops[idx]);
            }
          }
        }
      }

      this.throwOnBatchFailure(results);
      return results;
    }

    const chunkSize = this.resolveChunkSize(options.chunkSize);

    for (let start = 0; start < ops.length; start += chunkSize) {
      const end = Math.min(start + chunkSize, ops.length);
      for (let index = start; index < end; index++) {
        if (results[index].ok) continue;
        results[index] = await this.settleOne(index, ops[index]);
      }
    }

    this.throwOnBatchFailure(results);
    return results;
  }

  /** One `settleMany` op as its own `release`/`refund` transaction. */
  private async settleOne(
    index: number,
    op: BatchSettleOperation,
  ): Promise<BatchItemResult<BatchSettleOperation>> {
    try {
      const settled = op.kind === "release"
        ? await this.release({ escrowId: op.escrowId, caller: op.caller })
        : await this.refund({ escrowId: op.escrowId, caller: op.caller });
      return { index, item: op, ok: true, skipped: false, ...settled };
    } catch (error) {
      return { index, item: op, ok: false, skipped: false, error: batchErrorMessage(error) };
    }
  }

  /** One not-yet-successful result per input, pre-filled from `resumeFrom`. */
  private batchResults<T>(items: T[], resumeFrom?: BatchItemResult<T>[]): BatchItemResult<T>[] {
    const results: BatchItemResult<T>[] = items.map((item, index) => ({
      index,
      item,
      ok: false,
      skipped: false,
    }));
    for (const prior of resumeFrom ?? []) {
      if (!prior.ok || prior.index < 0 || prior.index >= results.length) continue;
      results[prior.index] = { ...prior, item: items[prior.index], skipped: true };
    }
    return results;
  }

  private throwOnBatchFailure<T>(results: BatchItemResult<T>[]): void {
    if (results.some((result) => !result.ok)) throw new BatchPartialFailureError(results);
  }

  /** Clamp a caller-supplied chunk size to the contract's max batch size. */
  private resolveChunkSize(requested?: number): number {
    if (requested === undefined || !Number.isFinite(requested) || requested < 1) return MAX_BATCH_SIZE;
    return Math.min(Math.floor(requested), MAX_BATCH_SIZE);
  }

  /**
   * Simulates a `release`, has the releaser sign only its short-lived contract
   * authorization entry, and returns the resulting transaction for a separate
   * relayer to sign and submit. The relayer is the transaction source, so it
   * pays the fee; no envelope signature is collected here. Keep the returned
   * authorization private and submit it before `expiresAtLedger`.
   */
  async authorizeRelease(params: RelayedAuthorizationParams): Promise<RelayedAuthorization> {
    return this.authorizeSettlement("release", params);
  }

  /**
   * Simulates a `refund` and collects only the releaser's contract auth entry,
   * leaving the envelope for the relayer to sign and pay for. Same lifetime and
   * privacy rules as `authorizeRelease`.
   */
  async authorizeRefund(params: RelayedAuthorizationParams): Promise<RelayedAuthorization> {
    return this.authorizeSettlement("refund", params);
  }

  /** A contract client that can build and simulate for `publicKey` but cannot sign. */
  private publicContractClient(publicKey: string): EscrowContractClient {
    return new EscrowContractClient({
      contractId: this.contractId,
      rpcUrl: this.rpcUrl,
      networkPassphrase: this.networkPassphrase,
      allowHttp: this.allowHttp,
      publicKey,
    });
  }

  /**
   * Builds and simulates a `create_escrow` for a payer who signs elsewhere (a
   * browser wallet, say) and returns the unsigned envelope. Nothing is signed
   * or submitted, and no secret key is needed.
   *
   * By default the payer is also the transaction source, so the wallet only
   * has to sign the envelope. Pass `source` to have another account pay the
   * fee; the payer then has to sign its auth entry too (see `authSigners`).
   *
   * Hand the returned `xdr` to the signer, then pass the signed XDR and the
   * `hash` to `submitSigned`. The transaction expires at `validUntilLedger`.
   */
  async prepareCreateEscrow(params: PrepareCreateEscrowParams): Promise<PreparedTransaction> {
    await this.ensureNetworkVerified();
    if ((params.feeRecipient === undefined) !== (params.feeBps === undefined)) {
      throw new TypeError("feeRecipient and feeBps must be given together, or both omitted");
    }
    if (params.feeBps !== undefined && (!Number.isInteger(params.feeBps) || params.feeBps < 0 || params.feeBps > MAX_FEE_BPS)) {
      throw new RangeError(`feeBps must be an integer between 0 and ${MAX_FEE_BPS} (10 %)`);
    }
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new Error(
        `conditionRef must be at most ${MAX_CONDITION_REF_LENGTH} bytes, got ${utf8ByteLength(params.conditionRef)}`
      );
    }
    const validForLedgers = params.validForLedgers ?? PREPARED_TX_TTL_LEDGERS;
    const authValidForLedgers = params.authValidForLedgers ?? validForLedgers;
    assertLedgerWindow("validForLedgers", validForLedgers);
    assertLedgerWindow("authValidForLedgers", authValidForLedgers);
    const source = params.source ?? params.payer;
    const client = this.publicContractClient(source);
    const createParams = {
      payer: params.payer,
      payee: params.payee,
      token: params.token,
      amount: params.amount,
      condition_ref: params.conditionRef,
      releaser: params.releaser,
      refund_after: params.refundAfter,
      notify_payee: params.notifyPayee ?? false,
      refund_to: params.refundTo,
      fee_recipient: params.feeRecipient,
      fee_bps: params.feeBps,
    };
    const assembled = await this.simulateWithTimeout(params.releaseNotBefore === undefined
      ? client.create_escrow(createParams)
      : client.create_escrow_release_time({
          ...createParams,
          release_not_before: params.releaseNotBefore,
        }));
    return this.finishPrepare(assembled, source, validForLedgers, authValidForLedgers, "create_escrow");
  }

  /**
   * Builds and simulates a `release` for a releaser that signs offline (a cold
   * key, a hardware signer, or a classic multisig account) and returns the
   * unsigned envelope. Nothing is signed or submitted. Sign `xdr` on the
   * offline machine; for a multisig releaser collect one signed copy per
   * signer and combine them with `mergeSignatures`; then send the result
   * through `submitSigned` from anywhere.
   *
   * The source account's sequence number is fixed when the transaction is
   * prepared. If that account sends anything else first, the prepared
   * transaction is dead: `submitSigned` detects it (`StaleSequenceError`) and
   * you must prepare and sign again. Single-releaser escrows only; M-of-N
   * quorum escrows settle through `releaseWithApprovals`.
   */
  async prepareRelease(params: PrepareSettlementParams): Promise<PreparedTransaction> {
    return this.prepareSettlement("release", params);
  }

  /** Like `prepareRelease`, but for `refund`. */
  async prepareRefund(params: PrepareSettlementParams): Promise<PreparedTransaction> {
    return this.prepareSettlement("refund", params);
  }

  private async prepareSettlement(
    method: "release" | "refund",
    params: PrepareSettlementParams,
  ): Promise<PreparedTransaction> {
    await this.ensureNetworkVerified();
    const validForLedgers = params.validForLedgers ?? OFFLINE_PREPARED_TX_TTL_LEDGERS;
    const authValidForLedgers = params.authValidForLedgers ?? validForLedgers;
    assertLedgerWindow("validForLedgers", validForLedgers);
    assertLedgerWindow("authValidForLedgers", authValidForLedgers);
    const source = params.source ?? params.releaser;
    const client = this.publicContractClient(source);
    const args = { escrow_id: params.escrowId, caller: params.releaser };
    const assembled = await this.simulateWithTimeout(method === "release" ? client.release(args) : client.refund(args));
    return this.finishPrepare(assembled, source, validForLedgers, authValidForLedgers, method);
  }

  /**
   * Combines signed copies of one prepared transaction into a single envelope
   * (see `mergeSignatures` in the offline-signing docs). Throws
   * `SignedTransactionMismatchError` if any copy is a different transaction.
   */
  mergeSignatures(signedXdrs: string[]): string {
    return mergeSignedTransactions(signedXdrs, this.networkPassphrase);
  }

  /**
   * Signs the Soroban auth entries addressed to `signer` in a prepared
   * transaction, for the case where `source` is a different account (see
   * `PreparedTransaction.authSigners`). Returns the updated envelope and its
   * new hash, so use the returned `hash` as `expectedHash` afterwards. Must run
   * before the envelope is signed. `validUntilLedger` is the auth entry's
   * expiration ledger (pass the prepared `authValidUntilLedger`); it defaults to
   * about a day from the current ledger.
   */
  async signAuthEntries(
    preparedXdr: string,
    signer: Keypair,
    options: { validUntilLedger?: number } = {},
  ): Promise<{ xdr: string; hash: string; signedEntries: number }> {
    const validUntilLedger = options.validUntilLedger
      ?? (await this.rpc.getLatestLedger()).sequence + OFFLINE_PREPARED_TX_TTL_LEDGERS;
    return signAuthEntriesInEnvelope(preparedXdr, signer, validUntilLedger, this.networkPassphrase);
  }

  /** Applies `transaction.simulateTimeoutMs` to a `prepare*` simulation. */
  private simulateWithTimeout<T>(simulation: Promise<T>): Promise<T> {
    return withStageTimeout(simulation, resolveLifecycleOptions(this.lifecycleOptions).simulateTimeoutMs, "Simulation");
  }

  /** Bounds a simulated transaction to a ledger window and describes it. */
  private async finishPrepare(
    assembled: AssembledTransaction<unknown>,
    source: string,
    validForLedgers: number,
    authValidForLedgers: number,
    label: string,
  ): Promise<PreparedTransaction> {
    if (assembled.isReadCall) {
      throw new Error(`${label} was simulated as a read call; no transaction was assembled.`);
    }
    const latest = await this.rpc.getLatestLedger();
    const validUntilLedger = latest.sequence + validForLedgers;
    const bounded = setLedgerBounds(assembled.toXDR(), validUntilLedger);
    const tx = TransactionBuilder.fromXDR(bounded, this.networkPassphrase) as Transaction;
    return {
      xdr: bounded,
      hash: tx.hash().toString("hex"),
      validUntilLedger,
      source,
      authSigners: authSignersOf(tx).filter((address) => address !== source),
      authValidUntilLedger: latest.sequence + authValidForLedgers,
    };
  }

  /**
   * Submits a transaction that was prepared here and signed elsewhere, and
   * waits for it to land.
   *
   * Before sending it checks, in order: that the envelope is signed, that its
   * hash matches `expectedHash` (when given), that its ledger window has not
   * passed (`PreparedTransactionExpiredError`), and that the source account's
   * sequence number has not moved (`StaleSequenceError`). With a
   * `feeBumpSigner` it first confirms the transaction only touches this
   * escrow contract (`assertSponsorable`), then wraps it in a capped fee-bump.
   * Returns the new escrow id when the transaction was a `create_escrow`.
   */
  async submitSigned(signedXdr: string, options: SubmitSignedOptions = {}): Promise<SubmitSignedResult> {
    await this.ensureNetworkVerified();
    const parsed = TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase);
    if (!(parsed instanceof Transaction)) {
      throw new TypeError("submitSigned expects a regular signed transaction, not an already fee-bumped envelope.");
    }
    const hash = parsed.hash().toString("hex");
    if (options.expectedHash !== undefined && options.expectedHash.toLowerCase() !== hash) {
      throw new SignedTransactionMismatchError(options.expectedHash.toLowerCase(), hash);
    }
    if (parsed.signatures.length === 0) throw new UnsignedTransactionError();

    const validUntilLedger = ledgerBoundsMax(parsed);
    if (validUntilLedger !== undefined) {
      const latest = await this.rpc.getLatestLedger();
      if (latest.sequence > validUntilLedger) {
        throw new PreparedTransactionExpiredError(validUntilLedger, latest.sequence);
      }
    }

    const source = parsed.source;
    const expectedSequence = BigInt(parsed.sequence) - 1n;
    const onChainSequence = BigInt((await this.rpc.getAccount(source)).sequenceNumber());
    if (onChainSequence !== expectedSequence) {
      throw new StaleSequenceError(source, expectedSequence, onChainSequence);
    }

    let toSend: Transaction | FeeBumpTransaction = parsed;
    if (options.feeBumpSigner) {
      this.assertSponsorable(signedXdr);
      // A fee-bump's base fee must be at least the inner transaction's fee
      // rate, and a Soroban transaction's fee includes its resource fee, so
      // the network-minimum default would be rejected. Default to the inner
      // rate (rounded up); `maxFee` still caps what the sponsor can pay.
      const innerRate = (BigInt(parsed.fee) + BigInt(parsed.operations.length) - 1n) / BigInt(parsed.operations.length);
      const bumped = this.feeBump(signedXdr, options.feeBumpSigner, {
        maxFee: options.maxFee ?? DEFAULT_SUBMIT_MAX_FEE,
        baseFee: options.baseFee ?? innerRate,
      });
      toSend = TransactionBuilder.fromXDR(bumped.xdr, this.networkPassphrase) as FeeBumpTransaction;
      // `feeBump` caps baseFee x (ops + 1); stellar-base then adds the Soroban
      // resource fee on top. Hold the sponsor to the fee actually charged.
      const maxFee = options.maxFee ?? DEFAULT_SUBMIT_MAX_FEE;
      const charged = BigInt(toSend.fee);
      if (charged > maxFee) throw new MaxFeeExceededError(charged, maxFee);
    }

    const pollAttempts = options.pollAttempts ?? 30;
    const { hash: txHash, response: final } = await sendAndConfirm(this.rpc, toSend, {
      lifecycle: resolveLifecycleOptions(this.lifecycleOptions, options.transaction),
      pollAttempts,
      onHash: options.onTransactionHash,
      onError: async (sent) => {
        const reason = sendErrorName(sent);
        if (reason === "txTooLate") {
          throw new PreparedTransactionExpiredError(validUntilLedger ?? 0, (await this.rpc.getLatestLedger()).sequence);
        }
        if (reason === "txBadSeq") {
          throw new StaleSequenceError(source, expectedSequence, onChainSequence);
        }
        throw new Error(`Transaction ${sent.hash} was rejected${reason ? `: ${reason}` : ""}.`);
      },
    });

    const returnValue = final.returnValue;
    const escrowId = returnValue && returnValue.switch().name === "scvU64"
      ? BigInt(scValToNative(returnValue) as bigint | number | string)
      : undefined;
    return {
      txHash,
      innerTxHash: hash,
      ...(escrowId !== undefined ? { escrowId } : {}),
    };
  }

  private async authorizeSettlement(
    settlement: "release" | "refund",
    params: RelayedAuthorizationParams,
  ): Promise<RelayedAuthorization> {
    await this.ensureNetworkVerified();
    const client = this.contractClient(params.relayer);
    const tx = settlement === "release"
      ? await client.release({ escrow_id: params.escrowId, caller: params.releaser.publicKey() })
      : await client.refund({ escrow_id: params.escrowId, caller: params.releaser.publicKey() });

    if (tx.isReadCall) {
      throw new Error(`${settlement} was simulated as a read call; no transaction was assembled.`);
    }

    const latestLedger = await this.rpc.getLatestLedger();
    const expiresAtLedger = latestLedger.sequence + RELAYED_AUTH_TTL_LEDGERS;

    // The relayer is the transaction source, so the envelope signature covers
    // its own auth; only the releaser's separate auth entry needs signing here.
    if (tx.needsNonInvokerSigningBy().includes(params.releaser.publicKey())) {
      await tx.signAuthEntries({
        signAuthEntry: contractSigner(params.releaser, this.networkPassphrase),
        expiration: expiresAtLedger,
      });
    }

    return { transaction: tx.toJSON(), expiresAtLedger };
  }

  /**
   * Signs a relayed authorization's envelope as `relayer` and submits it.
   * Rejects an authorization for a different settlement method than the one
   * named, so a `release` authorization cannot be smuggled through `refund`.
   * Returns the submitted transaction's hash.
   */
  async submitRelayed(
    settlement: "release" | "refund",
    authorization: RelayedAuthorization,
    relayer: EscrowSigner,
  ): Promise<{ txHash: string }> {
    let method: unknown;
    try {
      method = (JSON.parse(authorization.transaction) as { method?: unknown }).method;
    } catch (error) {
      throw new TypeError(`Relayed authorization is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (method !== settlement) {
      throw new TypeError(
        `Relayed authorization is for ${String(method) || "an unknown method"}, not ${settlement}.`
      );
    }

    await this.ensureNetworkVerified();
    const client = this.contractClient(relayer);
    const tx = client.txFromJSON<Result<void>>(authorization.transaction);
    const sent = assertTransactionSucceeded(await tx.signAndSend());
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Builds and simulates a `rotate_releaser` for a funded single-releaser
   * escrow (issue #326). Nothing is signed. The returned authorization lists
   * the auth entries still to sign (`pendingSigners`: the current releaser
   * and the payer, or one address when they are the same) and the ledger
   * they expire at. Each party then calls {@link signRotationAuth} with its
   * own key, and `source` (or anyone holding its key) calls
   * {@link submitRotation}.
   *
   * Checks client-side, before simulating, that the escrow is `Funded`, has
   * exactly one releaser, and that `newReleaser` is not the payee, the
   * contract or the current releaser ({@link RotationPreconditionError}).
   */
  async prepareRotateReleaser(params: PrepareRotateReleaserParams): Promise<RotationAuthorization> {
    const authValidForLedgers = params.authValidForLedgers ?? ROTATION_AUTH_TTL_LEDGERS;
    assertLedgerWindow("authValidForLedgers", authValidForLedgers);
    const escrow = await this.getEscrow(params.escrowId);
    if (escrow.status !== "Funded") {
      throw new RotationPreconditionError("NotFunded", `Escrow ${params.escrowId} is ${escrow.status}; only a Funded escrow can rotate its releaser.`);
    }
    if (escrow.releasers.length !== 1 || escrow.threshold !== 1) {
      throw new RotationPreconditionError(
        "NotSingleReleaser",
        `Escrow ${params.escrowId} has a ${escrow.threshold}-of-${escrow.releasers.length} releaser set; use rotate_releaser_with_approvals.`,
      );
    }
    const releaser = escrow.releasers[0]!;
    if (params.newReleaser === escrow.payee) {
      throw new RotationPreconditionError("NewReleaserIsPayee", "The new releaser cannot be the escrow's payee.");
    }
    if (params.newReleaser === this.contractId) {
      throw new RotationPreconditionError("NewReleaserIsContract", "The new releaser cannot be the escrow contract.");
    }
    if (params.newReleaser === releaser) {
      throw new RotationPreconditionError("NewReleaserUnchanged", "The new releaser is already the escrow's releaser.");
    }

    const client = this.publicContractClient(params.source);
    const tx = await client.rotate_releaser({
      escrow_id: params.escrowId,
      caller: releaser,
      new_releaser: params.newReleaser,
    });
    if (tx.isReadCall) {
      throw new Error("rotate_releaser was simulated as a read call; no transaction was assembled.");
    }
    const latest = await this.rpc.getLatestLedger();
    return {
      transaction: tx.toJSON(),
      expiresAtLedger: latest.sequence + authValidForLedgers,
      pendingSigners: tx.needsNonInvokerSigningBy(),
    };
  }

  /**
   * Prepares an M-of-N releaser rotation (issue #536). The approvers must be
   * distinct current releasers and meet the escrow threshold. The outgoing
   * releaser remains eligible to approve this rotation. The payer must also
   * authorize unless included among the approvers.
   *
   * Validates the escrow and all membership constraints before simulation.
   * The resulting authorization uses the same sign → submit flow as
   * {@link prepareRotateReleaser}.
   */
  async prepareRotateReleaserWithApprovals(
    params: PrepareRotateReleaserWithApprovalsParams,
  ): Promise<RotationAuthorization> {
    const authValidForLedgers = params.authValidForLedgers ?? ROTATION_AUTH_TTL_LEDGERS;
    assertLedgerWindow("authValidForLedgers", authValidForLedgers);

    if (params.approvers.length === 0) {
      throw new RotationPreconditionError("InsufficientApprovers", "At least one releaser approval is required.");
    }

    const approverAddresses = params.approvers.map(signerAddress);
    if (new Set(approverAddresses).size !== approverAddresses.length) {
      throw new RotationPreconditionError("DuplicateApprovers", "Each releaser may approve the rotation only once.");
    }

    const escrow = await this.getEscrow(params.escrowId);
    if (escrow.status !== "Funded") {
      throw new RotationPreconditionError(
        "NotFunded",
        `Escrow ${params.escrowId} is ${escrow.status}; only a Funded escrow can rotate its releasers.`,
      );
    }
    if (escrow.releasers.length < 2 || escrow.threshold < 1 || escrow.threshold > escrow.releasers.length) {
      throw new RotationPreconditionError(
        "NotQuorum",
        `Escrow ${params.escrowId} does not have a valid multi-member releaser set.`,
      );
    }
    if (!escrow.releasers.includes(params.oldReleaser)) {
      throw new RotationPreconditionError(
        "OldReleaserNotMember",
        "The releaser being replaced is not a current member of this escrow.",
      );
    }
    if (approverAddresses.length < escrow.threshold) {
      throw new RotationPreconditionError(
        "InsufficientApprovers",
        `This escrow requires ${escrow.threshold} distinct releaser approvals.`,
      );
    }
    for (const address of approverAddresses) {
      if (!escrow.releasers.includes(address)) {
        throw new RotationPreconditionError(
          "ApproverNotMember",
          `${address} is not a current releaser of this escrow.`,
        );
      }
    }
    if (escrow.releasers.includes(params.newReleaser)) {
      throw new RotationPreconditionError(
        "NewReleaserAlreadyMember",
        "The new releaser is already a member of this escrow.",
      );
    }
    if (params.newReleaser === escrow.payee) {
      throw new RotationPreconditionError("NewReleaserIsPayee", "The new releaser cannot be the escrow's payee.");
    }
    if (params.newReleaser === this.contractId) {
      throw new RotationPreconditionError("NewReleaserIsContract", "The new releaser cannot be the escrow contract.");
    }

    const tx = await this.publicContractClient(params.source).rotate_releaser_with_approvals({
      escrow_id: params.escrowId,
      approvers: approverAddresses,
      old_releaser: params.oldReleaser,
      new_releaser: params.newReleaser,
    });
    if (tx.isReadCall) {
      throw new Error("rotate_releaser_with_approvals was simulated as a read call; no transaction was assembled.");
    }

    const latest = await this.rpc.getLatestLedger();
    return {
      transaction: tx.toJSON(),
      expiresAtLedger: latest.sequence + authValidForLedgers,
      pendingSigners: tx.needsNonInvokerSigningBy(),
    };
  }

  /**
   * Signs `signer`'s own auth entry in a prepared releaser rotation and
   * nothing else. Refuses unsupported invocations, missing unsigned entries,
   * or expired authorizations (`AuthorizationExpiredError`). Each required
   * signer can sign the same copy in turn or separate copies in parallel;
   * {@link submitRotation} merges them.
   */
  async signRotationAuth(authorization: RotationAuthorization, signer: EscrowSigner): Promise<RotationAuthorization> {
    parseRotationTransaction(authorization);
    const current = (await this.rpc.getLatestLedger()).sequence;
    if (isRelayedAuthExpired(authorization.expiresAtLedger, current)) {
      throw new AuthorizationExpiredError(authorization.expiresAtLedger, current);
    }
    const address = signerAddress(signer);
    const tx = this.contractClient().txFromJSON<Result<void>>(authorization.transaction);
    if (!tx.needsNonInvokerSigningBy().includes(address)) {
      throw new RotationAuthorizationError(`${address} has no unsigned auth entry in this rotation.`);
    }
    const operation = tx.built?.operations[0] as { auth?: xdr.SorobanAuthorizationEntry[] } | undefined;
    assertRotationAuthScope(operation?.auth ?? [], this.contractId, address);
    await tx.signAuthEntries({
      address,
      signAuthEntry: contractSigner(signer, this.networkPassphrase),
      expiration: authorization.expiresAtLedger,
    });
    return {
      transaction: tx.toJSON(),
      expiresAtLedger: authorization.expiresAtLedger,
      pendingSigners: tx.needsNonInvokerSigningBy(),
    };
  }

  /**
   * Merges signed copies of a prepared releaser rotation and submits the
   * transaction using `submitter`. The submitter needs neither the releasers'
   * nor the payer's key. Checks expiry and rejects any missing required
   * authorization. Returns the transaction hash.
   */
  async submitRotation(
    authorizations: RotationAuthorization | RotationAuthorization[],
    submitter: EscrowSigner,
  ): Promise<{ txHash: string }> {
    const copies = Array.isArray(authorizations) ? authorizations : [authorizations];
    const transaction = mergeRotationAuthorizations(copies);
    const expiresAtLedger = Math.min(...copies.map((copy) => copy.expiresAtLedger));
    const current = (await this.rpc.getLatestLedger()).sequence;
    if (isRelayedAuthExpired(expiresAtLedger, current)) {
      throw new AuthorizationExpiredError(expiresAtLedger, current);
    }

    await this.ensureNetworkVerified();
    const tx = this.contractClient(submitter).txFromJSON<Result<void>>(transaction);
    const missing = tx.needsNonInvokerSigningBy();
    if (missing.length > 0) {
      throw new RotationAuthorizationError(`The rotation still needs auth from: ${missing.join(", ")}.`);
    }
    const sent = assertTransactionSucceeded(await tx.signAndSend());
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Estimates what a contract call will cost, in stroops, by simulating it
   * against the configured RPC. Nothing is signed or submitted.
   *
   * The resource fee carries a 20% buffer over the simulated minimum (rounded
   * up), because simulation can be a strop or two short of the real charge;
   * `minResourceFee` exposes the raw figure for callers that want their own
   * margin. Sponsors should treat `total` as the expected cost, not a promise
   * — fee-bump it with `maxFee` set to the most they are willing to pay.
   */
  async estimate(call: EstimateCallParams): Promise<FeeEstimate> {
    await this.ensureNetworkVerified();
    const contractId = call.contractId ?? this.contractId;
    const account = await this.rpc.getAccount(signerAddress(call.source));
    const transaction = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: contractId,
          function: call.method,
          args: call.args ?? [],
        }),
      )
      .setTimeout(30)
      .build();

    const estimateAttributes = isInstrumentationEnabled(this.instrumentation)
      ? { "contract.id": contractId, "contract.function": call.method }
      : EMPTY_SPAN_ATTRIBUTES;
    const simulation = await tracePhase(
      this.instrumentation,
      "simulate",
      estimateAttributes,
      () => this.rpc.simulateTransaction(transaction),
    );
    if (Api.isSimulationError(simulation)) {
      throw new Error(`Simulation failed for ${call.method}: ${simulation.error}`);
    }
    return computeFeeEstimate({
      minResourceFee: BigInt(simulation.minResourceFee),
      inclusionFee: BigInt(BASE_FEE) * BigInt(transaction.operations.length),
    });
  }

  /**
   * Wraps an already-signed transaction in a fee-bump paid by `sponsorSigner`.
   *
   * The wrapper's fee is `baseFee × (inner operations + 1)`, charged by the
   * fee-bump envelope; the cap is checked before anything is built, so a spike
   * either fits `maxFee` or throws `MaxFeeExceededError` — it is never silently
   * exceeded. Run `guardSponsorship` first when the inner transaction comes
   * from someone else.
   */
  feeBump(signedXdr: string, sponsorSigner: Keypair, options: FeeBumpOptions): FeeBumpResult {
    const inner = TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase);
    if (!(inner instanceof Transaction)) {
      throw new TypeError("feeBump expects a regular signed transaction, not an already fee-bumped envelope.");
    }
    const baseFee = options.baseFee ?? BigInt(BASE_FEE);
    if (baseFee < 1n) throw new RangeError("baseFee must be at least 1 strop.");
    const maxFee = BigInt(options.maxFee);
    if (maxFee < 0n) throw new RangeError("maxFee must not be negative.");

    // A fee-bump envelope carries one operation (the wrapped inner tx), so it
    // costs baseFee × (inner ops + 1). The inner fee itself is refunded.
    const fee = baseFee * BigInt(inner.operations.length + 1);
    if (fee > maxFee) throw new MaxFeeExceededError(fee, maxFee);

    const bump = TransactionBuilder.buildFeeBumpTransaction(
      sponsorSigner,
      baseFee.toString(),
      inner,
      this.networkPassphrase,
    );
    bump.sign(sponsorSigner);
    return { xdr: bump.toXDR(), fee, innerTxHash: inner.hash().toString("hex") };
  }

  /**
   * Verifies that a transaction only touches this escrow contract before a
   * sponsor pays for it. Every operation is inspected, and so is every
   * contract-address auth entry — an invocation can otherwise smuggle in a
   * transfer authorized against another contract. Account-address auth entries
   * (the payer/releaser signatures) are expected and allowed.
   */
  guardSponsorship(signedXdr: string): GuardResult {
    const reasons: string[] = [];
    const invokedContracts = new Set<string>();

    let inner: Transaction | FeeBumpTransaction;
    try {
      inner = TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase);
    } catch (error) {
      return {
        ok: false,
        reasons: [`could not decode transaction envelope: ${error instanceof Error ? error.message : String(error)}`],
        invokedContracts: [],
      };
    }
    // A fee-bump envelope is not sponsorable again; unwrap it so the inner
    // transaction is what gets judged (its hash is what executes).
    const transaction = inner instanceof FeeBumpTransaction ? inner.innerTransaction : inner;
    if (inner instanceof FeeBumpTransaction) {
      reasons.push("envelope is already a fee-bump transaction");
    }

    for (const operation of transaction.operations) {
      if (operation.type !== "invokeHostFunction") {
        reasons.push(`operation type "${operation.type}" is not a contract invocation`);
        continue;
      }
      const fn = operation.func;
      if (fn.switch().name !== "hostFunctionTypeInvokeContract") {
        reasons.push(`host function "${fn.switch().name}" is not a contract invocation`);
        continue;
      }
      const contractId = contractAddressOf(fn.invokeContract().contractAddress());
      if (!contractId) {
        reasons.push("contract invocation has no contract address");
        continue;
      }
      invokedContracts.add(contractId);
      if (contractId !== this.contractId) {
        reasons.push(`operation invokes foreign contract ${contractId}`);
      }

      for (const entry of operation.auth ?? []) {
        const credentials = entry.credentials();
        if (credentials.switch().name !== "sorobanCredentialsAddress") continue;
        const authContract = contractAddressOf(credentials.address().address());
        if (authContract && authContract !== this.contractId) {
          reasons.push(`auth entry targets foreign contract ${authContract}`);
        }
      }
    }

    if (transaction.operations.length === 0) reasons.push("transaction has no operations");
    return { ok: reasons.length === 0, reasons, invokedContracts: [...invokedContracts] };
  }

  /** Throws `SponsorshipGuardError` when `guardSponsorship` would reject. */
  assertSponsorable(signedXdr: string): void {
    const result = this.guardSponsorship(signedXdr);
    if (!result.ok) throw new SponsorshipGuardError(result.reasons);
  }

  /**
   * Releases an M-of-N escrow to its payee with at least `threshold`
   * distinct releaser approvals (docs/adr/0007). Each supplied keypair signs
   * the contract auth entry for this exact call; the first also pays the fee.
   * Returns the transaction's hash.
   */
  async releaseWithApprovals(params: SettlementApprovalsParams): Promise<{ txHash: string }> {
    return this.settleWithApprovals("release", params);
  }

  /**
   * Refunds an M-of-N escrow back to its payer with at least `threshold`
   * distinct releaser approvals (docs/adr/0007). The `refundAfter` timeout
   * path (`refund`) stays open to anyone and needs no approvals. Returns the
   * transaction's hash.
   */
  async refundWithApprovals(params: SettlementApprovalsParams): Promise<{ txHash: string }> {
    return this.settleWithApprovals("refund", params);
  }

  private async settleWithApprovals(
    settlement: "release" | "refund",
    params: SettlementApprovalsParams
  ): Promise<{ txHash: string }> {
    if (params.approvers.length === 0) {
      throw new Error("approvers must contain at least one releaser keypair");
    }
    const [invoker, ...additionalSigners] = params.approvers;
    const approverAddresses = params.approvers.map(signerAddress);
    if (new Set(approverAddresses).size !== approverAddresses.length) {
      throw new Error("approvers must not repeat a releaser keypair");
    }

    const client = this.contractClient(invoker);
    const sent = await this.invoke(
      settlement === "release" ? "release_with_approvals" : "refund_with_approvals",
      params.escrowId,
      () =>
        settlement === "release"
          ? client.release_with_approvals({ escrow_id: params.escrowId, approvers: approverAddresses })
          : client.refund_with_approvals({ escrow_id: params.escrowId, approvers: approverAddresses }),
      {
        address: signerAddress(invoker),
        beforeSign: async (tx) => {
          // Every non-invoker approver signs the contract auth entry. This is
          // part of the "sign" phase, so one span covers all signatures.
          for (const signer of additionalSigners) {
            await tx.signAuthEntries({ signAuthEntry: contractSigner(signer, this.networkPassphrase) });
          }
        },
      },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Reads one page of events emitted by this escrow contract, decoded into
   * typed {@link EscrowEvent} variants (unrecognised events come back as
   * `type: "unknown"`).
   */
  async getEvents(params: GetEventsParams): Promise<GetEventsResult> {
    if (params.cursor !== undefined && params.fromLedger !== undefined) {
      throw new TypeError("Provide either cursor or fromLedger, not both.");
    }
    if (params.fromLedger !== undefined && (!Number.isSafeInteger(params.fromLedger) || params.fromLedger < 1)) {
      throw new RangeError("fromLedger must be a positive safe integer.");
    }
    // Validate the arguments before any network work, so a bad call fails
    // fast and never depends on RPC availability.
    await this.ensureNetworkVerified();
    const filter: Api.EventFilter = { type: "contract", contractIds: [this.contractId] };
    const request: Api.GetEventsRequest = "cursor" in params && params.cursor !== undefined
      ? { cursor: params.cursor, filters: [filter], limit: 100 }
      : { startLedger: params.fromLedger, filters: [filter], limit: 100 };
    let response: Api.GetEventsResponse;
    try {
      response = await this.rpc.getEvents(request);
    } catch (error) {
      if (isRetentionError(error)) throw new EventCursorExpiredError(error instanceof Error ? error.message : undefined);
      throw error;
    }
    const allowed = params.types ? new Set(params.types) : undefined;
    const events: EscrowEvent[] = [];
    for (const raw of response.events) {
      if (raw.type !== "contract" || raw.contractId?.toString() !== this.contractId) continue;
      const nativeTopics = raw.topic.map(safeScValToNative);
      const data = safeScValToNative(raw.value);
      const base = { ledger: raw.ledger, cursor: raw.id, transactionHash: raw.txHash, data };
      const typed = decodeNonLifecycleEvent(nativeTopics, data);
      if (typed) {
        if (allowed && !allowed.has(typed.type)) continue;
        const typedId = "escrowId" in typed ? typed.escrowId : undefined;
        if (params.escrowId !== undefined && typedId !== params.escrowId) continue;
        events.push({ ...base, ...typed });
        continue;
      }
      // Recurring-schedule events (`schedule`, `created`, id) carry a
      // schedule id, not an escrow id, so never read them as lifecycle events.
      const eventName = nativeTopics[0] === "schedule"
        ? undefined
        : nativeTopics.find((v): v is EscrowLifecycleEventType => v === "created" || v === "released" || v === "refunded" || v === "cancelled");
      const unknownName = nativeTopics.find((v) => typeof v === "string") as string | undefined;
      const type = eventName;
      if (type && allowed && !allowed.has(type)) continue;
      // A malformed schedule event keeps its unknown shape and, like a decoded
      // one, has no escrow id: its numeric topic is a schedule id.
      const rawId = nativeTopics[0] === "schedule"
        ? undefined
        : nativeTopics.find((v): v is bigint | number => typeof v === "bigint" || (typeof v === "number" && Number.isSafeInteger(v)));
      const escrowId = rawId === undefined ? undefined : BigInt(rawId);
      if (params.escrowId !== undefined && escrowId !== params.escrowId) continue;
      if (type && escrowId !== undefined) {
        // Schema 1 or 2 (issue #291, docs/adr/0017); omitted when the payload
        // matches neither, e.g. a newer schema than this SDK knows.
        const snapshot = decodeEscrowSnapshot(data);
        events.push({ ...base, type, escrowId, ...(snapshot ? { snapshot } : {}) });
      }
      else events.push({ ...base, type: "unknown", ...(unknownName ? { eventName: unknownName } : {}), ...(escrowId !== undefined ? { escrowId } : {}), topics: nativeTopics });
    }
    return { events, nextCursor: response.cursor };
  }

  /**
   * Moves a `Funded` single-releaser escrow's `refund_after` later with the
   * payer's and releaser's consent (issue #41, docs/adr/0004). The current
   * deadline must exist and not have passed, and `newDeadline` must be
   * strictly later. The payer is the transaction source; the releaser signs
   * its own auth entry unless it is the same address. Returns the
   * transaction's hash.
   */
  async extendRefundAfter(params: ExtendRefundAfterParams): Promise<{ txHash: string }> {
    const payer = signerAddress(params.payer);
    const releaser = signerAddress(params.releaser);
    const call: LifecycleCall = {
      method: "extend_refund_after",
      escrowId: params.escrowId,
      payer,
      releaser,
      newDeadline: params.newDeadline,
    };
    if (params.checkPreconditions !== false) await this.checkLifecycleCall(call);
    const client = this.contractClient(params.payer);
    const sent = await this.invoke(
      "extend_refund_after",
      params.escrowId,
      () => client.extend_refund_after({ escrow_id: params.escrowId, new_deadline: params.newDeadline }),
      {
        address: payer,
        beforeSign: async (tx) => {
          const pending = tx.needsNonInvokerSigningBy();
          const unknown = pending.filter((address) => address !== releaser);
          if (unknown.length > 0) {
            throw new Error(`extend_refund_after needs authorization from ${unknown.join(", ")}, which is neither the payer nor the releaser.`);
          }
          if (pending.includes(releaser)) {
            await tx.signAuthEntries({
              signAuthEntry: contractSigner(params.releaser, this.networkPassphrase),
            });
          }
        },
      },
    );
    sent.result.unwrap();
    return { txHash: sent.sendTransactionResponse!.hash };
  }

  /**
   * Polls event pages in order. Each handler call is awaited before the next
   * event is delivered, so slow handlers apply back-pressure without drops.
   * The returned stop function ends polling; persist the last delivered
   * event cursor (or the cursor from getEvents) to resume after restart.
   */
  subscribe(handler: (event: EscrowEvent) => void | Promise<void>, options: SubscribeOptions = {}): () => void {
    const pollIntervalMs = options.pollIntervalMs ?? 5_000;
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 1) throw new RangeError("pollIntervalMs must be at least 1.");
    let stopped = false;
    let cursor = options.cursor;
    const poll = async (): Promise<void> => {
      while (!stopped) {
        try {
          const page = cursor !== undefined
            ? await this.getEvents({ cursor, types: options.types, escrowId: options.escrowId })
            : await this.getEvents({ fromLedger: (await this.rpc.getLatestLedger()).sequence, types: options.types, escrowId: options.escrowId });
          for (const event of page.events) {
            if (stopped) break;
            await handler(event);
            cursor = event.cursor;
          }
          // Advance across pages with no matching events, including filtered events.
          cursor = page.nextCursor;
        } catch (error) {
          if (!stopped) {
            if (options.onError) options.onError(error);
            else queueMicrotask(() => { throw error; });
          }
          return;
        }
        if (!stopped) await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
      }
    };
    void poll();
    return () => { stopped = true; };
  }
}

export {
  FakeClock,
  FakeEscrowClient,
  FakeEscrowError,
  type FakeEscrowClientConfig,
  type FakeEscrowErrorCode,
  type FakeFailure,
  type FakeFailureKind,
  type FakeOperation,
} from "./testing.js";
