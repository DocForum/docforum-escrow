import { describe, expect, it } from "vitest";
import { collectInfo, formatInfo, readSdkVersion, type InfoSource } from "../src/cli-info.js";
import { SUPPORTED_CONTRACT_VERSIONS } from "../src/contract-version.js";
import pkg from "../package.json" with { type: "json" };

const target = { contractId: "CCONTRACT", networkPassphrase: "Test SDF Network ; September 2015" };
const admin = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF";

function source(overrides: Partial<InfoSource> = {}): InfoSource {
  return {
    getContractVersion: async () => "3.0.0",
    isPaused: async () => false,
    getPauseAdmin: async () => admin,
    getAllowedTokens: async () => [],
    getNextEscrowId: async () => 42n,
    ...overrides,
  };
}

describe("docforum-escrow info", () => {
  it("collects every field and prints it", async () => {
    const info = await collectInfo(source({ isPaused: async () => true, getAllowedTokens: async () => ["CTOKA", "CTOKB"] }), target);
    expect(info).toEqual({
      ...target,
      contractVersion: "3.0.0",
      supportedVersions: SUPPORTED_CONTRACT_VERSIONS,
      paused: true,
      pauseAdmin: admin,
      allowedTokens: ["CTOKA", "CTOKB"],
      nextEscrowId: "42",
      warnings: [],
    });
    const text = formatInfo(info);
    expect(text).toContain("Contract:          CCONTRACT");
    expect(text).toContain("Network:           Test SDF Network ; September 2015");
    expect(text).toContain("Contract version:  3.0.0");
    expect(text).toContain("SDK supports:      >=2.0.0 <4.0.0");
    expect(text).toContain("Paused:            yes");
    expect(text).toContain(`Pause admin:       ${admin}`);
    expect(text).toContain("Allowed tokens:    CTOKA, CTOKB");
    expect(text).toContain("Next escrow id:    42");
    expect(text).not.toContain("Warning");
  });

  it('prints "any token" for an open allowlist and "none" for no pause admin', async () => {
    const info = await collectInfo(source({ getPauseAdmin: async () => undefined }), target);
    const text = formatInfo(info);
    expect(text).toContain("Allowed tokens:    any token");
    expect(text).toContain("Pause admin:       none");
    expect(text).toContain("Paused:            no");
  });

  it("warns when the contract version is outside the supported range", async () => {
    for (const version of ["1.9.0", "4.0.0"]) {
      const info = await collectInfo(source({ getContractVersion: async () => version }), target);
      expect(info.warnings).toEqual([expect.stringContaining(`${version} is outside this SDK's supported range`)]);
      expect(formatInfo(info)).toContain("Warning: Contract version " + version);
    }
  });

  it("reports an older deployment without version() as unknown instead of failing", async () => {
    const info = await collectInfo(source({ getContractVersion: async () => null }), target);
    expect(info.contractVersion).toBe("unknown");
    expect(formatInfo(info)).toContain("Contract version:  unknown");
    expect(info.warnings).toEqual([expect.stringContaining("cannot be confirmed")]);
  });

  it("reports a missing contract function as unknown, but rethrows other failures", async () => {
    const missing = () => Promise.reject(new Error("HostError: Error(WasmVm, MissingValue): trying to invoke non-existent contract function is_paused"));
    const info = await collectInfo(source({ isPaused: missing, getNextEscrowId: missing }), target);
    expect(info.paused).toBe("unknown");
    expect(info.pauseAdmin).toBe("unknown");
    expect(info.nextEscrowId).toBe("unknown");
    await expect(
      collectInfo(source({ getAllowedTokens: () => Promise.reject(new Error("rpc unreachable")) }), target),
    ).rejects.toThrow("rpc unreachable");
  });

  it("serializes to JSON with no bigint values", async () => {
    const info = await collectInfo(source(), target);
    expect(JSON.parse(JSON.stringify(info)).nextEscrowId).toBe("42");
  });
});

describe("docforum-escrow --version", () => {
  it("reads the SDK package version with no contract id", () => {
    expect(readSdkVersion()).toBe(pkg.version);
  });
  it("falls back to unknown when no matching package.json is above the directory", () => {
    expect(readSdkVersion("/")).toBe("unknown");
  });
});
