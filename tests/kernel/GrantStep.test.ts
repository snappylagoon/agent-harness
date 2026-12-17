import { describe, expect, test } from "bun:test";

import { GrantEventKind, grantStep, GrantStatus, PluginTrust } from "@agent-harness/kernel";
import type { GrantEvent, GrantState } from "@agent-harness/kernel";

const requested: GrantState = { status: GrantStatus.Requested, requestId: "r1", bundleHash: "h1" };
const granted: GrantState = { status: GrantStatus.Granted, grantedBy: "p", grantedAt: 5, expiresAt: 99, bundleHash: "h1", requestId: "r1" };
const at = (status: "denied" | "revoked" | "expired"): GrantState => ({ status, at: 7, bundleHash: "h1" });

const declared = (trust: PluginTrust): GrantEvent => ({ kind: GrantEventKind.Declared, trust, requestId: "r2", bundleHash: "h2", now: 10 });
const approved: GrantEvent = { kind: GrantEventKind.Approved, requestId: "r1", bundleHash: "h1", grantedBy: "me", now: 20, expiresAt: 50 };
const denied: GrantEvent = { kind: GrantEventKind.Denied, requestId: "r1", bundleHash: "h1", now: 21 };
const revoked: GrantEvent = { kind: GrantEventKind.Revoked, now: 30 };
const expired: GrantEvent = { kind: GrantEventKind.Expired, now: 31 };
const codeChanged: GrantEvent = { kind: GrantEventKind.CodeChanged, bundleHash: "h2", requestId: "r2" };
const dropped: GrantEvent = { kind: GrantEventKind.DeclarationDropped, now: 40 };

describe("grantStep transitions", () => {
  test.each([
    ["none + declared (user)", null, declared(PluginTrust.User), { status: "requested", requestId: "r2", bundleHash: "h2" }],
    ["none + declared (bundled) is granted, no expiry", null, declared(PluginTrust.Bundled), { status: "granted", expiresAt: null, bundleHash: "h2" }],
    ["requested + approved", requested, approved, { status: "granted", grantedBy: "me", grantedAt: 20, expiresAt: 50, bundleHash: "h1", requestId: "r1" }],
    ["requested + denied", requested, denied, { status: "denied", at: 21, bundleHash: "h1" }],
    ["granted + revoked", granted, revoked, { status: "revoked", at: 30, bundleHash: "h1" }],
    ["granted + expired", granted, expired, { status: "expired", at: 31, bundleHash: "h1" }],
    ["granted + code_changed", granted, codeChanged, { status: "requested", requestId: "r2", bundleHash: "h2" }],
    ["denied + declared", at("denied"), declared(PluginTrust.User), { status: "requested", requestId: "r2", bundleHash: "h2" }],
    ["revoked + declared", at("revoked"), declared(PluginTrust.Marketplace), { status: "requested", requestId: "r2", bundleHash: "h2" }],
    ["expired + declared", at("expired"), declared(PluginTrust.SelfEdited), { status: "requested", requestId: "r2", bundleHash: "h2" }],
    ["requested + declaration_dropped", requested, dropped, { status: "revoked", at: 40, bundleHash: "h1" }],
    ["granted + declaration_dropped", granted, dropped, { status: "revoked", at: 40, bundleHash: "h1" }],
    ["denied + declaration_dropped", at("denied"), dropped, { status: "revoked", at: 40, bundleHash: "h1" }],
    ["expired + declaration_dropped", at("expired"), dropped, { status: "revoked", at: 40, bundleHash: "h1" }],
  ] as const)("%s", (_label, from, event, expected) => {
    expect(grantStep(from as GrantState | null, event as GrantEvent)).toMatchObject(expected);
  });

  test("none + declaration_dropped stays none", () => {
    expect(grantStep(null, dropped)).toBeNull();
  });

  test("a bundled grant is not reset by code_changed", () => {
    expect(grantStep(granted, { ...codeChanged, trust: PluginTrust.Bundled })).toBe(granted);
  });
});

describe("grantStep stale, duplicate and illegal events return the same record", () => {
  test.each([
    ["approval with a wrong request id", requested, { ...approved, requestId: "old" }],
    ["approval with a wrong hash", requested, { ...approved, bundleHash: "old" }],
    ["denial with a wrong request id", requested, { ...denied, requestId: "old" }],
    ["duplicate approval", granted, approved],
    ["duplicate revoke", at("revoked"), revoked],
    ["approved from none", null, approved],
    ["approved from denied", at("denied"), approved],
    ["revoked from requested", requested, revoked],
    ["expired from requested", requested, expired],
    ["code_changed from requested", requested, codeChanged],
    ["code_changed from denied", at("denied"), codeChanged],
    ["declared while requested", requested, declared(PluginTrust.User)],
    ["declared while granted", granted, declared(PluginTrust.User)],
    ["declaration_dropped while revoked", at("revoked"), dropped],
  ] as const)("%s", (_label, from, event) => {
    expect(grantStep(from as GrantState | null, event as GrantEvent)).toBe(from as GrantState | null);
  });
});
