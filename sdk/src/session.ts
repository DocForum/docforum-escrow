/**
 * Absolute session lifetime policy (issue #1502).
 *
 * A session has a fixed maximum lifetime set by the account role at creation
 * time. Refreshing rotates the refresh token but never extends that absolute
 * deadline, so an active session cannot live indefinitely. Changing a role's
 * lifetime revokes refresh tokens for sessions that the new lifetime already
 * places in the past.
 */

/** Role-specific session lifetime configuration, in milliseconds. */
export interface SessionLifetimeOptions {
  /** Lifetime by account role. */
  roleLifetimesMs: Record<string, number>;
  /** Lifetime used when a role has no explicit entry. */
  defaultLifetimeMs: number;
  /** Injectable clock for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Audit hook; events contain identifiers, never refresh-token secrets. */
  onAudit?: (event: SessionAuditEvent) => void;
}

/** Audit event emitted by {@link SessionLifetimePolicy}. */
export interface SessionAuditEvent {
  /** What happened. */
  type: "session.created" | "session.refreshed" | "session.expired" | "session.revoked" | "lifetime.changed";
  /** Session identifier. */
  sessionId?: string;
  /** Account role when relevant. */
  role?: string;
  /** Absolute expiry timestamp when relevant. */
  expiresAt?: number;
  /** Clock value at the event. */
  at: number;
}

/** A refresh was attempted after the session's absolute lifetime ended. */
export class AbsoluteSessionLifetimeError extends Error {
  readonly name = "AbsoluteSessionLifetimeError";
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly now: number;
  constructor(sessionId: string, expiresAt: number, now: number) {
    super(`Session ${sessionId} exceeded its absolute lifetime at ${new Date(expiresAt).toISOString()}.`);
    this.sessionId = sessionId;
    this.expiresAt = expiresAt;
    this.now = now;
  }
}

interface SessionRecord {
  id: string;
  role: string;
  createdAt: number;
  expiresAt: number;
  active: boolean;
}

interface RefreshTokenRecord {
  sessionId: string;
  revoked: boolean;
}

let sessionCounter = 0;

function newId(prefix: string): string {
  sessionCounter += 1;
  return `${prefix}_${sessionCounter.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Tracks sessions with a fixed, role-configured absolute lifetime independent
 * of refresh activity.
 */
export class SessionLifetimePolicy {
  private readonly roleLifetimes = new Map<string, number>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly refreshTokens = new Map<string, RefreshTokenRecord>();
  private readonly now: () => number;
  private readonly onAudit: SessionLifetimeOptions["onAudit"];

  constructor(private readonly options: SessionLifetimeOptions) {
    if (!Number.isFinite(options.defaultLifetimeMs) || options.defaultLifetimeMs <= 0) {
      throw new RangeError("defaultLifetimeMs must be positive.");
    }
    for (const [role, lifetime] of Object.entries(options.roleLifetimesMs)) {
      this.assertLifetime(lifetime);
      this.roleLifetimes.set(role, lifetime);
    }
    this.now = options.now ?? Date.now;
    this.onAudit = options.onAudit;
  }

  /** The absolute lifetime configured for a role, in milliseconds. */
  lifetimeForRole(role: string): number {
    return this.roleLifetimes.get(role) ?? this.options.defaultLifetimeMs;
  }

  /** Creates a session and its first refresh token. */
  createSession(input: { role: string; now?: number }): {
    sessionId: string;
    refreshToken: string;
    expiresAt: number;
  } {
    const at = input.now ?? this.now();
    const expiresAt = at + this.lifetimeForRole(input.role);
    const session: SessionRecord = {
      id: newId("session"),
      role: input.role,
      createdAt: at,
      expiresAt,
      active: true,
    };
    this.sessions.set(session.id, session);
    const refreshToken = this.issueRefreshToken(session.id);
    this.emit({ type: "session.created", sessionId: session.id, role: session.role, expiresAt, at });
    return { sessionId: session.id, refreshToken, expiresAt };
  }

  /**
   * Refreshes a session. Rejects once the absolute lifetime has passed,
   * regardless of earlier refresh activity, and revokes that session's tokens.
   */
  refresh(input: { refreshToken: string; now?: number }): {
    sessionId: string;
    refreshToken: string;
    expiresAt: number;
  } {
    const at = input.now ?? this.now();
    const token = this.refreshTokens.get(input.refreshToken);
    if (!token || token.revoked) throw new Error("Invalid or revoked refresh token.");
    const session = this.sessions.get(token.sessionId);
    if (!session || !session.active) throw new Error("Invalid or revoked refresh token.");
    if (at >= session.expiresAt) {
      this.revokeSessionTokens(session.id);
      session.active = false;
      this.emit({ type: "session.expired", sessionId: session.id, role: session.role, expiresAt: session.expiresAt, at });
      throw new AbsoluteSessionLifetimeError(session.id, session.expiresAt, at);
    }
    token.revoked = true;
    const refreshToken = this.issueRefreshToken(session.id);
    this.emit({ type: "session.refreshed", sessionId: session.id, role: session.role, expiresAt: session.expiresAt, at });
    return { sessionId: session.id, refreshToken, expiresAt: session.expiresAt };
  }

  /**
   * Changes a role's absolute lifetime. Active sessions whose expiry under the
   * new lifetime is already in the past have their refresh tokens revoked.
   */
  setRoleLifetime(role: string, lifetimeMs: number, now?: number): string[] {
    this.assertLifetime(lifetimeMs);
    const at = now ?? this.now();
    this.roleLifetimes.set(role, lifetimeMs);
    const expiredSessionIds: string[] = [];
    for (const session of this.sessions.values()) {
      if (!session.active || session.role !== role) continue;
      const newExpiry = session.createdAt + lifetimeMs;
      if (newExpiry <= at) {
        this.revokeSessionTokens(session.id);
        session.active = false;
        expiredSessionIds.push(session.id);
        this.emit({ type: "session.expired", sessionId: session.id, role, expiresAt: newExpiry, at });
      }
    }
    this.emit({ type: "lifetime.changed", role, at });
    return expiredSessionIds;
  }

  /** Revokes one session and all of its refresh tokens. */
  revokeSession(sessionId: string, now?: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.active = false;
    this.revokeSessionTokens(session.id);
    this.emit({ type: "session.revoked", sessionId: session.id, role: session.role, expiresAt: session.expiresAt, at: now ?? this.now() });
  }

  /** Whether a session still exists and has not expired. */
  isActive(sessionId: string, now?: number): boolean {
    const session = this.sessions.get(sessionId);
    const at = now ?? this.now();
    return Boolean(session && session.active && at < session.expiresAt);
  }

  private issueRefreshToken(sessionId: string): string {
    const token = newId("rt");
    this.refreshTokens.set(token, { sessionId, revoked: false });
    return token;
  }

  private revokeSessionTokens(sessionId: string): void {
    for (const token of this.refreshTokens.values()) {
      if (token.sessionId === sessionId) token.revoked = true;
    }
  }

  private assertLifetime(lifetimeMs: number): void {
    if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0) {
      throw new RangeError("Session lifetime must be a positive finite number.");
    }
  }

  private emit(event: SessionAuditEvent): void {
    try {
      this.onAudit?.(event);
    } catch {
      // Audit observers must never break session handling.
    }
  }
}
