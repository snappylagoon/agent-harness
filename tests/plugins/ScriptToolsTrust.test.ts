import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ToolScope } from "@agent-harness/plugin-script-tools/Scopes";
import { ToolTrust, TrustVerdict } from "@agent-harness/plugin-script-tools/Trust";

let dir = "";
let file = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ah-trust-"));
  file = join(dir, "tool-trust.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const P = ToolScope.project;
const U = ToolScope.user;

describe("tool trust", () => {
  test("a project tool on a new machine needs approval", () => {
    expect(new ToolTrust(file).trustOf(P, "/p1", "t", "h1")).toBe(TrustVerdict.needsApproval);
  });

  test("after approve the same hash is trusted, a changed hash needs approval again", () => {
    const trust = new ToolTrust(file);
    trust.approve(P, "/p1", "t", "h1");
    expect(new ToolTrust(file).trustOf(P, "/p1", "t", "h1")).toBe(TrustVerdict.trusted);
    expect(trust.trustOf(P, "/p1", "t", "h2")).toBe(TrustVerdict.needsApproval);
  });

  test("a user tool is trusted by its creation, a project tool is not", () => {
    const trust = new ToolTrust(file);
    trust.recordCreated(U, "t", "h1");
    trust.recordCreated(P, "t", "h1");
    expect(trust.trustOf(U, null, "t", "h1")).toBe(TrustVerdict.trusted);
    expect(trust.trustOf(P, "/p1", "t", "h1")).toBe(TrustVerdict.needsApproval);
  });

  test("two projects with one tool name do not share trust", () => {
    const trust = new ToolTrust(file);
    trust.approve(P, "/p1", "t", "h1");
    expect(trust.trustOf(P, "/p2", "t", "h1")).toBe(TrustVerdict.needsApproval);
  });

  test("revoke removes the trust", () => {
    const trust = new ToolTrust(file);
    trust.approve(P, "/p1", "t", "h1");
    trust.revoke(P, "/p1", "t");
    expect(trust.trustOf(P, "/p1", "t", "h1")).toBe(TrustVerdict.needsApproval);
  });

  test.each(["{not json", "[1,2]", "null"])("a corrupt file %j reads as empty and can be written over", (text) => {
    writeFileSync(file, text);
    const trust = new ToolTrust(file);
    expect(trust.trustOf(U, null, "t", "h1")).toBe(TrustVerdict.needsApproval);
    trust.approve(U, null, "t", "h1");
    expect(trust.trustOf(U, null, "t", "h1")).toBe(TrustVerdict.trusted);
  });
});
