/**
 * Decoding for the `ESCROW` lifecycle snapshot payload (issue #291,
 * docs/adr/0017).
 *
 * Two layouts exist on-chain:
 *
 * - **schema 1** — the unversioned flat tuple of 12 values, or 13 with the
 *   nested `(fee_recipient, fee_bps)` pair (docs/adr/0010). It has no
 *   `refund_to`, `release_not_before`, payout shares or attester.
 * - **schema 2** — `(2, (payer, payee, token, amount, condition_ref,
 *   status), (releasers, threshold), (refund_after, refund_to),
 *   (release_not_before, requires_acceptance, accepted_at, notify_payee),
 *   payees, (fee_recipient, fee_bps), attester, spender)`. `payees` is a list of
 *   `(payee, basis_points)` pairs; an empty list means the ordinary single
 *   10 000-bps share to `payee`.
 *
 * Values a later contract appends (a new top-level slot, or a trailing value
 * in a group) are ignored. A leading version the SDK does not know is
 * rejected rather than read as either layout.
 */

/** The schema version the newest contract publishes. */
export const ESCROW_EVENT_SCHEMA_VERSION = 2;

/** One payout share of a released escrow, in basis points of the net amount. */
export interface EscrowSnapshotPayeeShare {
  payee: string;
  basisPoints: number;
}

/** Fields every snapshot layout carries. */
interface EscrowSnapshotCommon {
  payer: string;
  payee: string;
  token: string;
  amount: bigint;
  conditionRef: string;
  status: string;
  releasers: string[];
  threshold: number;
  refundAfter?: bigint;
  notifyPayee: boolean;
  requiresAcceptance: boolean;
  acceptedAt?: bigint;
  feeRecipient?: string;
  feeBps?: number;
}

/**
 * A schema-1 snapshot. It never carried `refundTo`, `releaseNotBefore`,
 * `payees` or `attester`; read those with `getEscrow` while the escrow is
 * `Funded`.
 */
export interface EscrowSnapshotV1 extends EscrowSnapshotCommon {
  schemaVersion: 1;
}

/** A schema-2 snapshot: every stored `EscrowData` field. */
export interface EscrowSnapshotV2 extends EscrowSnapshotCommon {
  schemaVersion: 2;
  /** Where every refund path sends the funds (docs/adr/0009). */
  refundTo: string;
  /** Earliest ledger timestamp (unix seconds) at which release is allowed. */
  releaseNotBefore?: bigint;
  /** Payout shares in order; one full share to `payee` for an ordinary escrow. */
  payees: EscrowSnapshotPayeeShare[];
  /** Attester ed25519 public key as lowercase hex, when one is set. */
  attester?: string;
  /** Third party that funded the escrow through an allowance (`create_escrow_from`). */
  spender?: string;
}

/** A decoded lifecycle snapshot; switch on `schemaVersion`. */
export type EscrowSnapshot = EscrowSnapshotV1 | EscrowSnapshotV2;

function isInt(value: unknown): value is bigint | number {
  return typeof value === "bigint" || (typeof value === "number" && Number.isSafeInteger(value));
}

function optBigInt(value: unknown): bigint | undefined | null {
  if (value === undefined || value === null) return undefined;
  return isInt(value) ? BigInt(value) : null;
}

function optNumber(value: unknown): number | undefined | null {
  if (value === undefined || value === null) return undefined;
  return isInt(value) ? Number(value) : null;
}

function group(value: unknown, minLength: number): unknown[] | undefined {
  return Array.isArray(value) && value.length >= minLength ? value : undefined;
}

function hex(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Uint8Array) return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
  return null;
}

/** The unit enum variant may decode as a plain string or a one-element array. */
function statusName(value: unknown): string | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : undefined;
}

function common(
  values: {
    payer: unknown; payee: unknown; token: unknown; amount: unknown; conditionRef: unknown; status: unknown;
    releasers: unknown; threshold: unknown; refundAfter: unknown; notifyPayee: unknown;
    requiresAcceptance: unknown; acceptedAt: unknown; feeRecipient: unknown; feeBps: unknown;
  },
): EscrowSnapshotCommon | undefined {
  const { payer, payee, token, amount, conditionRef, releasers, threshold, notifyPayee, requiresAcceptance, feeRecipient } = values;
  const status = statusName(values.status);
  if (typeof payer !== "string" || typeof payee !== "string" || typeof token !== "string") return undefined;
  if (!isInt(amount) || typeof conditionRef !== "string" || status === undefined) return undefined;
  if (!Array.isArray(releasers) || !releasers.every((r) => typeof r === "string") || !isInt(threshold)) return undefined;
  if (typeof notifyPayee !== "boolean" || typeof requiresAcceptance !== "boolean") return undefined;
  const refundAfter = optBigInt(values.refundAfter);
  const acceptedAt = optBigInt(values.acceptedAt);
  const feeBps = optNumber(values.feeBps);
  if (refundAfter === null || acceptedAt === null || feeBps === null) return undefined;
  if (feeRecipient !== undefined && feeRecipient !== null && typeof feeRecipient !== "string") return undefined;
  return {
    payer,
    payee,
    token,
    amount: BigInt(amount),
    conditionRef,
    status,
    releasers: releasers as string[],
    threshold: Number(threshold),
    ...(refundAfter !== undefined ? { refundAfter } : {}),
    notifyPayee,
    requiresAcceptance,
    ...(acceptedAt !== undefined ? { acceptedAt } : {}),
    ...(typeof feeRecipient === "string" ? { feeRecipient } : {}),
    ...(feeBps !== undefined ? { feeBps } : {}),
  };
}

function decodeV2(raw: unknown[]): EscrowSnapshotV2 | undefined {
  const parties = group(raw[1], 6);
  const auth = group(raw[2], 2);
  const refund = group(raw[3], 2);
  const release = group(raw[4], 4);
  const fee = group(raw[6], 2);
  if (!parties || !auth || !refund || !release || !fee || !Array.isArray(raw[5])) return undefined;
  const base = common({
    payer: parties[0], payee: parties[1], token: parties[2], amount: parties[3], conditionRef: parties[4], status: parties[5],
    releasers: auth[0], threshold: auth[1],
    refundAfter: refund[0],
    notifyPayee: release[3], requiresAcceptance: release[1], acceptedAt: release[2],
    feeRecipient: fee[0], feeBps: fee[1],
  });
  const refundTo = refund[1];
  const releaseNotBefore = optBigInt(release[0]);
  const attester = hex(raw[7]);
  const spender = raw[8];
  if (!base || typeof refundTo !== "string" || releaseNotBefore === null || attester === null) return undefined;
  if (spender !== undefined && spender !== null && typeof spender !== "string") return undefined;
  const payees: EscrowSnapshotPayeeShare[] = [];
  for (const share of raw[5] as unknown[]) {
    if (!Array.isArray(share) || typeof share[0] !== "string" || !isInt(share[1])) return undefined;
    payees.push({ payee: share[0], basisPoints: Number(share[1]) });
  }
  if (payees.length === 0) payees.push({ payee: base.payee, basisPoints: 10_000 });
  return {
    schemaVersion: 2,
    ...base,
    refundTo,
    ...(releaseNotBefore !== undefined ? { releaseNotBefore } : {}),
    payees,
    ...(attester !== undefined ? { attester } : {}),
    ...(typeof spender === "string" ? { spender } : {}),
  };
}

function decodeV1(raw: unknown[]): EscrowSnapshotV1 | undefined {
  if (raw.length !== 12 && raw.length !== 13) return undefined;
  const fee = raw.length === 13 ? group(raw[12], 2) : [undefined, undefined];
  if (!fee) return undefined;
  const base = common({
    payer: raw[0], payee: raw[1], token: raw[2], amount: raw[3], conditionRef: raw[4],
    releasers: raw[5], threshold: raw[6], refundAfter: raw[7], notifyPayee: raw[8],
    requiresAcceptance: raw[9], acceptedAt: raw[10], status: raw[11],
    feeRecipient: fee[0], feeBps: fee[1],
  });
  return base ? { schemaVersion: 1, ...base } : undefined;
}

/**
 * Decodes an `ESCROW` lifecycle event's data (as native values, e.g. from
 * `scValToNative`) in either layout. Returns `undefined` for a payload that
 * matches neither, including a schema version newer than this SDK knows —
 * never a mis-aligned read.
 */
export function decodeEscrowSnapshot(data: unknown): EscrowSnapshot | undefined {
  if (!Array.isArray(data) || data.length === 0) return undefined;
  const lead = data[0];
  if (isInt(lead)) {
    return Number(lead) === ESCROW_EVENT_SCHEMA_VERSION && data.length >= 8 ? decodeV2(data) : undefined;
  }
  return decodeV1(data);
}
