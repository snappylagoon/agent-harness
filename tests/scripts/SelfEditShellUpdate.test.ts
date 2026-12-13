import { describe, expect, test } from "bun:test";

import { ANSWER } from "../../scripts/selfedit/Approval";
import type { ApprovalRequest } from "../../scripts/selfedit/Approval";
import {
  buildUpdaterManifest,
  channelApprove,
  isNewerVersion,
  parseUpdaterManifest,
  planShellUpdate,
  runShellUpdate,
  ShellUpdateOutcome,
} from "../../scripts/selfedit/ShellUpdate";
import type { ShellUpdatePorts, UpdaterManifest } from "../../scripts/selfedit/ShellUpdate";

const ENTRY = { signature: "sig", url: "https://example.com/app.exe" };
const input = { version: "1.2.0", notes: "n", pubDate: new Date("2026-01-01T00:00:00Z"), platforms: { "windows-x86_64": ENTRY } };
const MANIFEST: UpdaterManifest = buildUpdaterManifest(input);

describe("buildUpdaterManifest", () => {
  test("builds the wire shape", () => {
    expect(MANIFEST).toEqual({ version: "1.2.0", notes: "n", pub_date: "2026-01-01T00:00:00.000Z", platforms: { "windows-x86_64": ENTRY } });
  });

  test.each([
    ["signature", { ...input, platforms: { w: { ...ENTRY, signature: "" } } }],
    ["url", { ...input, platforms: { w: { ...ENTRY, url: "http://example.com/a" } } }],
    ["version", { ...input, version: "1.2" }],
    ["platforms", { ...input, platforms: {} }],
  ])("rejects a bad %s", (field, bad) => {
    expect(() => buildUpdaterManifest(bad)).toThrow(field);
  });

  test("http is allowed for localhost only", () => {
    expect(() => buildUpdaterManifest({ ...input, platforms: { w: { ...ENTRY, url: "http://127.0.0.1:8080/a" } } })).not.toThrow();
  });
});

describe("parseUpdaterManifest", () => {
  test("round-trips a built manifest", () => {
    expect(parseUpdaterManifest(JSON.stringify(MANIFEST))).toEqual(MANIFEST);
  });

  test.each([
    ["extra", { ...MANIFEST, extra: 1 }],
    ["signature", { ...MANIFEST, platforms: { w: { signature: "", url: ENTRY.url } } }],
    ["bogus", { ...MANIFEST, platforms: { w: { ...ENTRY, bogus: 1 } } }],
    ["version", { ...MANIFEST, version: "x" }],
    ["pub_date", { ...MANIFEST, pub_date: "nope" }],
    ["platforms", { ...MANIFEST, platforms: {} }],
  ])("rejects and names %s", (key, bad) => {
    expect(() => parseUpdaterManifest(JSON.stringify(bad))).toThrow(key);
  });

  test("rejects text that is not JSON", () => {
    expect(() => parseUpdaterManifest("{")).toThrow("JSON");
  });
});

describe("isNewerVersion", () => {
  test.each([
    ["1.0.0", "1.0.1", true],
    ["1.0.0", "1.0.0", false],
    ["1.2.0", "1.1.9", false],
    ["1.0.0-beta.1", "1.0.0", true],
    ["1.0.0", "1.0.0-beta.1", false],
    ["1.0.0-beta.2", "1.0.0-beta.10", true],
    ["1.0.0-alpha", "1.0.0-beta", true],
    ["1.0.0-1", "1.0.0-alpha", true],
    ["1.0.0-alpha", "1.0.0-alpha.1", true],
  ])("%s -> %s is %p", (current, candidate, expected) => {
    expect(isNewerVersion(current, candidate)).toBe(expected);
  });
});

describe("planShellUpdate", () => {
  const plan = (over: Partial<Parameters<typeof planShellUpdate>[0]>) =>
    planShellUpdate({ current: "1.0.0", manifest: MANIFEST, target: "windows-x86_64", activeSidecarPointer: null, ...over });

  test.each([
    ["not newer", { current: "1.2.0" }],
    ["target missing", { target: "linux-x86_64" }],
  ])("none when %s", (_name, over) => {
    expect(plan(over)).toMatchObject({ action: "none", resetSidecarPointer: false });
  });

  test.each([
    [null, false],
    ["sidecar-1.3.0.exe", true],
  ])("update with pointer %p resets %p", (pointer, reset) => {
    expect(plan({ activeSidecarPointer: pointer })).toMatchObject({ action: "update", entry: ENTRY, resetSidecarPointer: reset });
  });
});

type Fake = { ports: ShellUpdatePorts; calls: string[]; notes: { level: string; outcome: string }[] };
function fake(over: Partial<ShellUpdatePorts> = {}): Fake {
  const calls: string[] = [];
  const notes: { level: string; outcome: string }[] = [];
  const ports: ShellUpdatePorts = {
    check: async () => (calls.push("check"), JSON.stringify(MANIFEST)),
    approve: async () => (calls.push("approve"), { approved: true, by: "user" }),
    backup: async () => void calls.push("backup"),
    install: async () => void calls.push("install"),
    resetPointer: async () => void calls.push("reset"),
    restorePointer: async () => void calls.push("restore"),
    notify: { notify: async (note) => void (calls.push("notify"), notes.push(note)) },
    journal: () => undefined,
    clock: { now: () => 1000, sleep: async () => undefined },
    ...over,
  };
  return { ports, calls, notes };
}
const OPTS = { current: "1.0.0", target: "windows-x86_64", activeSidecarPointer: "sidecar-1.3.0.exe" };

describe("runShellUpdate", () => {
  test("approved: check, approve, backup, reset, install, notify in that order", async () => {
    const { ports, calls } = fake();
    expect(await runShellUpdate(OPTS, ports)).toMatchObject({ outcome: ShellUpdateOutcome.Installed, from: "1.0.0", to: "1.2.0" });
    expect(calls).toEqual(["check", "approve", "backup", "reset", "install", "notify"]);
  });

  test("up to date asks nobody", async () => {
    const { ports, calls } = fake();
    expect((await runShellUpdate({ ...OPTS, current: "1.2.0" }, ports)).outcome).toBe(ShellUpdateOutcome.UpToDate);
    expect(calls).toEqual(["check"]);
  });

  test.each([
    ["rejected", { approved: false, by: "user" }],
    ["timeout", { approved: false, by: "timeout" }],
  ])("%s installs nothing", async (_name, answer) => {
    const { ports, calls } = fake({ approve: async () => (calls.push("approve"), answer) });
    expect((await runShellUpdate(OPTS, ports)).outcome).toBe(ShellUpdateOutcome.Rejected);
    expect(calls).toEqual(["check", "approve"]);
  });

  test("a backup failure is failed, loud, and leaves the pointer alone", async () => {
    const { ports, calls, notes } = fake({ backup: async () => { throw new Error("disk full"); } });
    const result = await runShellUpdate(OPTS, ports);
    expect([result.outcome, result.reason]).toEqual([ShellUpdateOutcome.Failed, "backup failed: disk full"]);
    expect(calls).toEqual(["check", "approve", "notify"]);
    expect(notes[0]).toMatchObject({ level: "error", outcome: ShellUpdateOutcome.Failed });
  });

  test("an install failure restores the pointer and reports failed", async () => {
    const { ports, calls, notes } = fake({ install: async () => { throw new Error("bad signature"); } });
    expect((await runShellUpdate(OPTS, ports)).outcome).toBe(ShellUpdateOutcome.Failed);
    expect(calls).toEqual(["check", "approve", "backup", "reset", "restore", "notify"]);
    expect(notes[0]?.level).toBe("error");
  });

  test("an unhealthy shell after the restart is failed", async () => {
    const { ports } = fake({ verifyAfterRestart: async () => false });
    expect((await runShellUpdate(OPTS, ports)).outcome).toBe(ShellUpdateOutcome.Failed);
  });
});

describe("channelApprove", () => {
  test.each([
    [ANSWER.Approve, true, "user"],
    [ANSWER.Reject, false, "user"],
    [null, false, "timeout"],
  ])("answer %p", async (answer, approved, by) => {
    const asked: ApprovalRequest[] = [];
    const approve = channelApprove({ publish: async (request) => void asked.push(request), wait: async () => answer }, () => "ap1", 1000);
    expect(await approve({ from: "1.0.0", to: "1.2.0", notes: "", target: "t", resetSidecarPointer: false })).toEqual({ approved, by });
    expect(asked[0]?.approvalId).toBe("ap1");
  });
});
