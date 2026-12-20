import { Buffer } from "buffer";
import { Keypair, TransactionBuilder, hash } from "@stellar/stellar-sdk";
import type {
  SignAuthEntry as StellarSignAuthEntry,
  SignTransaction as StellarSignTransaction,
  Signer as StellarSigner,
} from "@stellar/stellar-sdk/contract";

/** Environment and tenant a signing key is allowed to serve. */
export interface SignerScope {
  /** Deployment environment, e.g. `"testnet"` or `"production"`. */
  environment: string;
  /** Optional tenant or deal identifier; when set, requests must match it. */
  tenant?: string;
}

/** Audit record emitted for every signing request; never contains secret material. */
export interface SignerAuditEvent {
  /** Signing operation requested. */
  operation: "transaction" | "auth-entry";
  /** Public key used (public material only). */
  address: string;
  /** Requested environment, when supplied. */
  environment?: string;
  /** Requested tenant, when supplied. */
  tenant?: string;
  /** Whether the request was signed or rejected. */
  outcome: "signed" | "rejected";
}

/** A signing request was rejected because it was outside the key's configured scope. */
export class SignerScopeError extends Error {
  readonly name = "SignerScopeError";
  readonly operation: "transaction" | "auth-entry";
  readonly scope: "environment" | "tenant";
  constructor(operation: "transaction" | "auth-entry", scope: "environment" | "tenant") {
    super(`Signer rejected the ${operation}: ${scope} scope mismatch.`);
    this.operation = operation;
    this.scope = scope;
  }
}

/** Network and scope context supplied to every signing operation. */
export interface SignerOptions {
  networkPassphrase: string;
  address: string;
  /** Environment the caller expects the key to belong to. */
  environment?: string;
  /** Tenant or deal the caller expects the key to belong to. */
  tenant?: string;
}

/** Optional scope and audit configuration for a signer. */
export interface SignerScopeOptions {
  /** Restrict this key to one environment and optional tenant. */
  scope?: SignerScope;
  /** Audit hook; receives identifiers and outcome, never secret material. */
  onAudit?: (event: SignerAuditEvent) => void;
}

function checkScope(scope: SignerScope | undefined, opts: SignerOptions, operation: "transaction" | "auth-entry"): void {
  if (!scope) return;
  if (opts.environment !== undefined && scope.environment !== opts.environment) {
    throw new SignerScopeError(operation, "environment");
  }
  if (scope.tenant !== undefined && opts.tenant !== undefined && scope.tenant !== opts.tenant) {
    throw new SignerScopeError(operation, "tenant");
  }
}

function emitAudit(
  onAudit: SignerScopeOptions["onAudit"],
  event: SignerAuditEvent,
): void {
  try {
    onAudit?.(event);
  } catch {
    // Audit hooks must never break a signing request.
  }
}

/** A transport-independent signer for account, wallet, KMS, or HSM backends. */
export interface Signer {
  /** Returns the Stellar public key associated with this signer. */
  publicKey(): string;
  /** Signs a transaction XDR and returns the signed transaction XDR. */
  signTransaction(xdr: string, opts: SignerOptions): Promise<string>;
  /** Signs a Soroban authorization entry when the backend supports it. */
  signAuthEntry?(authEntry: string, opts: SignerOptions): Promise<string>;
}

/** A safe, typed wrapper for failures raised by an external signing backend. */
export class SignerError extends Error {
  readonly operation: "transaction" | "auth-entry";
  override readonly cause?: unknown;

  constructor(operation: "transaction" | "auth-entry", cause?: unknown) {
    super(`Signer failed while signing a ${operation}.`);
    this.name = "SignerError";
    this.operation = operation;
    this.cause = cause;
  }
}

export function isPluggableSigner(value: unknown): value is Signer {
  return typeof value === "object" && value !== null &&
    typeof (value as { publicKey?: unknown }).publicKey === "function" &&
    typeof (value as { signTransaction?: unknown }).signTransaction === "function";
}

function checkNetwork(opts: SignerOptions, expected: string, operation: "transaction" | "auth-entry"): void {
  if (opts.networkPassphrase !== expected) {
    throw new SignerError(operation, new Error("network passphrase mismatch"));
  }
}

/** Adapts a local Keypair to the pluggable signer surface. */
export class KeypairSigner implements Signer {
  constructor(
    private readonly keypair: Keypair,
    private readonly networkPassphrase: string,
    private readonly options: SignerScopeOptions = {},
  ) {}

  /** Returns the public key of the wrapped keypair. */
  publicKey(): string {
    return this.keypair.publicKey();
  }

  /** Signs a transaction after checking network and key scope. */
  async signTransaction(xdr: string, opts: SignerOptions): Promise<string> {
    try {
      checkNetwork(opts, this.networkPassphrase, "transaction");
      checkScope(this.options.scope, opts, "transaction");
      const transaction = TransactionBuilder.fromXDR(xdr, this.networkPassphrase);
      transaction.sign(this.keypair);
      emitAudit(this.options.onAudit, {
        operation: "transaction",
        address: this.publicKey(),
        environment: opts.environment,
        tenant: opts.tenant,
        outcome: "signed",
      });
      return transaction.toXDR();
    } catch (error) {
      emitAudit(this.options.onAudit, {
        operation: "transaction",
        address: this.publicKey(),
        environment: opts.environment,
        tenant: opts.tenant,
        outcome: "rejected",
      });
      if (error instanceof SignerError || error instanceof SignerScopeError) throw error;
      throw new SignerError("transaction", error);
    }
  }

  /** Signs an authorization entry after checking network and key scope. */
  async signAuthEntry(authEntry: string, opts: SignerOptions): Promise<string> {
    try {
      checkNetwork(opts, this.networkPassphrase, "auth-entry");
      checkScope(this.options.scope, opts, "auth-entry");
      const signature = this.keypair.sign(hash(Buffer.from(authEntry, "base64"))).toString("base64");
      emitAudit(this.options.onAudit, {
        operation: "auth-entry",
        address: this.publicKey(),
        environment: opts.environment,
        tenant: opts.tenant,
        outcome: "signed",
      });
      return signature;
    } catch (error) {
      emitAudit(this.options.onAudit, {
        operation: "auth-entry",
        address: this.publicKey(),
        environment: opts.environment,
        tenant: opts.tenant,
        outcome: "rejected",
      });
      if (error instanceof SignerError || error instanceof SignerScopeError) throw error;
      throw new SignerError("auth-entry", error);
    }
  }
}

/** Endpoint and request options for a remote signing service. */
export interface RemoteSignerOptions extends SignerScopeOptions {
  url: string;
  publicKey: string;
  headers?: Record<string, string>;
  /** Optional fetch implementation for custom runtimes and tests. */
  fetch?: typeof fetch;
}

/** Small reference HTTP adapter; the endpoint must never receive a secret key. */
export class RemoteSigner implements Signer {
  private readonly request: typeof fetch;

  constructor(private readonly options: RemoteSignerOptions) {
    this.request = options.fetch ?? globalThis.fetch;
    if (typeof this.request !== "function") {
      throw new TypeError("RemoteSigner requires fetch or a runtime with fetch.");
    }
  }

  /** Returns the public key configured for the remote signer. */
  publicKey(): string {
    return this.options.publicKey;
  }

  /** Requests a remote signature for transaction XDR. */
  signTransaction(xdr: string, opts: SignerOptions): Promise<string> {
    return this.requestSigning("transaction", xdr, opts);
  }

  /** Requests a remote signature for a Soroban authorization entry. */
  signAuthEntry(authEntry: string, opts: SignerOptions): Promise<string> {
    return this.requestSigning("auth-entry", authEntry, opts);
  }

  private async requestSigning(
    kind: "transaction" | "auth-entry",
    payload: string,
    opts: SignerOptions,
  ): Promise<string> {
    try {
      checkScope(this.options.scope, opts, kind);
      const response = await this.request(this.options.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.options.headers },
        body: JSON.stringify({
          kind,
          xdr: payload,
          networkPassphrase: opts.networkPassphrase,
          publicKey: this.publicKey(),
          environment: opts.environment,
          tenant: opts.tenant,
          keyScope: this.options.scope,
        }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json() as { signedXdr?: unknown };
      if (typeof body.signedXdr !== "string" || body.signedXdr.length === 0) {
        throw new Error("invalid signing response");
      }
      emitAudit(this.options.onAudit, {
        operation: kind,
        address: this.publicKey(),
        environment: opts.environment,
        tenant: opts.tenant,
        outcome: "signed",
      });
      return body.signedXdr;
    } catch (error) {
      emitAudit(this.options.onAudit, {
        operation: kind,
        address: this.publicKey(),
        environment: opts.environment,
        tenant: opts.tenant,
        outcome: "rejected",
      });
      if (error instanceof SignerError || error instanceof SignerScopeError) throw error;
      throw new SignerError(kind, error);
    }
  }
}

/** Converts the SDK signer to the callback shape expected by Stellar bindings. */
export function toStellarSigner(signer: Signer, networkPassphrase: string): StellarSigner {
  const address = signer.publicKey();
  const signTransaction: StellarSignTransaction = async (xdr, opts) => {
    try {
      return {
        signedTxXdr: await signer.signTransaction(xdr, {
          networkPassphrase: opts?.networkPassphrase ?? networkPassphrase,
          address: opts?.address ?? address,
        }),
        signerAddress: address,
      };
    } catch (error) {
      if (error instanceof SignerError) throw error;
      throw new SignerError("transaction", error);
    }
  };
  const signAuthEntry: StellarSignAuthEntry | undefined = signer.signAuthEntry
    ? async (authEntry, opts) => {
      try {
        return {
          signedAuthEntry: await signer.signAuthEntry!(authEntry, {
            networkPassphrase: opts?.networkPassphrase ?? networkPassphrase,
            address: opts?.address ?? address,
          }),
          signerAddress: address,
        };
      } catch (error) {
        if (error instanceof SignerError) throw error;
        throw new SignerError("auth-entry", error);
      }
    }
    : undefined;
  return { address, signTransaction, signAuthEntry };
}
