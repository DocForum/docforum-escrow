import { describe, expect, it } from "vitest";
import { AbsoluteSessionLifetimeError, SessionLifetimePolicy, type SessionAuditEvent } from "../src/session.js";

describe("SessionLifetimePolicy", () => {
  it("rejects refresh beyond the absolute lifetime even after frequent refreshes", () => {
    const policy = new SessionLifetimePolicy({
      roleLifetimesMs: { admin: 10_000, viewer: 60_000 },
      defaultLifetimeMs: 30_000,
    });
    const created = policy.createSession({ role: "admin", now: 0 });
    const refreshed = policy.refresh({ refreshToken: created.refreshToken, now: 4_000 });
    expect(refreshed.expiresAt).toBe(10_000);
    expect(() => policy.refresh({ refreshToken: refreshed.refreshToken, now: 10_000 })).toThrow(AbsoluteSessionLifetimeError);
  });

  it("uses the role lifetime and revoked refresh token after rotation", () => {
    const policy = new SessionLifetimePolicy({
      roleLifetimesMs: { viewer: 60_000 },
      defaultLifetimeMs: 30_000,
    });
    const created = policy.createSession({ role: "viewer", now: 100 });
    expect(created.expiresAt).toBe(60_100);
    policy.refresh({ refreshToken: created.refreshToken, now: 200 });
    expect(() => policy.refresh({ refreshToken: created.refreshToken, now: 300 })).toThrow(/revoked/);
  });

  it("revokes affected refresh tokens when a role lifetime shrinks", () => {
    const audit: SessionAuditEvent[] = [];
    const policy = new SessionLifetimePolicy({
      roleLifetimesMs: { viewer: 60_000 },
      defaultLifetimeMs: 30_000,
      onAudit: (event) => audit.push(event),
    });
    const created = policy.createSession({ role: "viewer", now: 0 });
    const expired = policy.setRoleLifetime("viewer", 5_000, 10_000);
    expect(expired).toEqual([created.sessionId]);
    expect(policy.isActive(created.sessionId, 10_000)).toBe(false);
    expect(() => policy.refresh({ refreshToken: created.refreshToken, now: 10_000 })).toThrow(/revoked/);
    expect(audit.some((event) => event.type === "session.expired" && event.sessionId === created.sessionId)).toBe(true);
  });

  it("audits session expiry without exposing refresh tokens", () => {
    const audit: SessionAuditEvent[] = [];
    const policy = new SessionLifetimePolicy({
      roleLifetimesMs: { viewer: 1_000 },
      defaultLifetimeMs: 1_000,
      onAudit: (event) => audit.push(event),
    });
    const created = policy.createSession({ role: "viewer", now: 0 });
    expect(() => policy.refresh({ refreshToken: created.refreshToken, now: 2_000 })).toThrow(AbsoluteSessionLifetimeError);
    expect(audit.at(-1)).toMatchObject({ type: "session.expired", sessionId: created.sessionId, expiresAt: 1_000 });
    expect(JSON.stringify(audit)).not.toContain(created.refreshToken);
  });
});
