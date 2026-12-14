import { describe, expect, test } from "bun:test";

import { MemoryBus } from "@agent-harness/event-bus";
import { EventType } from "@agent-harness/event-bus";

import { ANSWER, busApprovalChannel, requestApproval, requestData } from "../../scripts/selfedit/Approval";
import type { ApprovalChannel, ApprovalRequest } from "../../scripts/selfedit/Approval";
import { parsePolicy } from "../../scripts/selfedit/Policy";
import { ApprovalBy, ApprovalDecision, buildProof, parseProof } from "../../scripts/selfedit/Proof";
import type { ProofBundle } from "../../scripts/selfedit/Proof";

const POLICY = parsePolicy("max_usd: 5\nauto_approve:\n  enabled: true\n  max_files: 5\n  max_insertions: 100\n  allowed_paths: [docs/]\n");
const AT = new Date("2026-01-01T00:00:00.000Z");

const gate = { id: "G01", tier: "fast", lane: "offline", command: "x", status: "PASS", reason: undefined, startedAt: 0, endedAt: 1, seconds: 1, tests: {}, logPath: "" };
const bundle = (path: string): ProofBundle =>
  buildProof({
    sha: "abc123", base: "main", worktree: "/w", createdAt: AT.toISOString(), logLines: [], diffStatText: ` ${path} | 2 ++\n 1 file changed, 2 insertions(+)`,
    report: { meta: { usdPerModel: {} }, steps: [gate], tierStatus: { fast: "PASS", live: "NOT RUN", app: "NOT RUN" } } as never,
    reportMd: null,
  });

const SAFE = bundle("docs/a.md");
const RISKY = bundle("src/a.ts");
const CONTEXT = { sessionId: "session", jobId: "job", attempt: 1, baseSha: "a".repeat(40), candidateSha: "b".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40), artifactDigest: "e".repeat(64), policyDigest: "f".repeat(64) };

function fakeChannel(answer: "approve" | "reject" | null): ApprovalChannel & { asked: ApprovalRequest[] } {
  const asked: ApprovalRequest[] = [];
  return { asked, publish: async (request) => void asked.push(request), wait: async () => answer };
}

const run = (proof: ProofBundle, channel: ApprovalChannel, files: Record<string, string> = {}) =>
  requestApproval({ bundle: proof, policy: POLICY, channel, now: () => AT, newId: () => "ap1", dir: "out", writer: { mkdir: () => undefined, write: (path, text) => void (files[path] = text) } });

describe("requestApproval", () => {
  test.each([{ sessionId: " " }, { jobId: "" }, { attempt: 0 }])("invalid job approval scope %j cannot publish an unscoped question", async patch => {
    const channel = fakeChannel("approve");
    await expect(requestApproval({ bundle: RISKY, policy: POLICY, channel, now: () => AT, newId: () => "approval", context: { ...CONTEXT, ...patch } })).rejects.toThrow("approval_scope_required");
    expect(channel.asked).toEqual([]);
  });
  test("a final-commit policy question pins evidence and the existing session privacy path", async () => {
    const channel = fakeChannel("approve");
    await requestApproval({ bundle: RISKY, policy: POLICY, channel, now: () => AT, newId: () => "approval", context: CONTEXT });
    expect(requestData(channel.asked[0]!)).toMatchObject({ session_id: CONTEXT.sessionId, job_id: CONTEXT.jobId, attempt: 1,
      evidence: { merge_sha: CONTEXT.mergeSha, artifact_digest: CONTEXT.artifactDigest, policy_digest: CONTEXT.policyDigest } });
  });
  test("a bundle inside the policy is approved by the policy and nobody is asked", async () => {
    const channel = fakeChannel(null);
    const outcome = await run(SAFE, channel);
    expect([outcome.approved, outcome.approval, channel.asked.length]).toEqual([true, { decision: ApprovalDecision.AutoApproved, by: ApprovalBy.Policy, at: AT.toISOString() }, 0]);
  });

  test.each([
    ["approve", true, ApprovalDecision.Approved, ApprovalBy.User],
    ["reject", false, ApprovalDecision.Rejected, ApprovalBy.User],
    [null, false, ApprovalDecision.Rejected, ApprovalBy.Timeout],
  ] as const)("a risky bundle asks once; answer %p", async (answer, approved, decision, by) => {
    const channel = fakeChannel(answer);
    const outcome = await run(RISKY, channel);
    expect([outcome.approved, outcome.approval.decision, outcome.approval.by, channel.asked.length]).toEqual([approved, decision, by, 1]);
    expect(channel.asked[0]).toMatchObject({ approvalId: "ap1", sha: "abc123", reasons: expect.arrayContaining([expect.stringContaining("outside the allowed")]) });
  });

  test("the answer is written to proof.json and proof.md", async () => {
    const files: Record<string, string> = {};
    await run(RISKY, fakeChannel(ANSWER.Approve), files);
    expect([parseProof(files["out/proof.json"] ?? "")?.approval?.decision, files["out/proof.md"]]).toEqual([ApprovalDecision.Approved, expect.stringContaining("approval: approved by user")]);
  });
});

describe("busApprovalChannel", () => {
  test("a scoped approval ignores an answer without the exact request identity", async () => {
    const bus = new MemoryBus(); const channel = busApprovalChannel(bus, () => new Promise(() => undefined));
    let answered = false;
    const pending = requestApproval({ bundle: RISKY, policy: POLICY, channel, now: () => AT, newId: () => "scoped", context: CONTEXT }).then(result => { answered = true; return result; });
    await Bun.sleep(20);
    await bus.publish({ type: EventType.SelfEditApprovalAnswered, source: "host", subject: null, data: { approval_id: "scoped", decision: "approve" } });
    await Bun.sleep(20); expect(answered).toBe(false);
    const asked = (await bus.read([EventType.SelfEditApprovalRequested], 0, 10)).events[0]!;
    await bus.publish({ type: EventType.SelfEditApprovalAnswered, source: "host", subject: null, data: { ...asked.data, decision: "approve" } });
    expect((await pending).approved).toBe(true);
  });
  test("publishes the request and returns the answer of that id", async () => {
    const bus = new MemoryBus();
    const channel = busApprovalChannel(bus, () => new Promise(() => undefined));
    const pending = run(RISKY, channel);
    await Bun.sleep(20);
    await bus.publish({ type: EventType.SelfEditApprovalAnswered, source: "host", subject: null, data: { approval_id: "other", decision: "reject" } });
    await bus.publish({ type: EventType.SelfEditApprovalAnswered, source: "host", subject: null, data: { approval_id: "ap1", decision: "approve" } });
    const outcome = await pending;
    const asked = (await bus.read([EventType.SelfEditApprovalRequested], 0, 10)).events;
    expect([outcome.approval.decision, asked.map((event) => event.data["approval_id"])]).toEqual([ApprovalDecision.Approved, ["ap1"]]);
  });

  test("no answer before the fake clock fires is a timeout rejection", async () => {
    const channel = busApprovalChannel(new MemoryBus(), async () => undefined);
    const outcome = await run(RISKY, channel);
    expect([outcome.approval.decision, outcome.approval.by]).toEqual([ApprovalDecision.Rejected, ApprovalBy.Timeout]);
  });
});
