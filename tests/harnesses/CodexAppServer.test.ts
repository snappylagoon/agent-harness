import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { AiAgentEventKind, AiPermissionMode, AiSteerDeliveryUncertainty } from "@agent-harness/agent";
import type { AiSteer, IAiSteerDelivery, IAiSteerDeliveryAttempt } from "@agent-harness/agent";
import { CodexAppServerHarness, CodexApprovalPolicy, CodexBinding, CodexSandbox } from "@agent-harness/harnesses";
import { USER } from "../agent/harnessSupport";
import { GatewayModel } from "../bdd/plugins/ModelGateway/GatewaySteps";
import { CodexModelRouteKind } from "@agent-harness/harnesses/codex/Protocol";
import { AiErrorCode, AiMessageSchema, AiRole, storedFileBytesPart, storedFileTextPart } from "@agent-harness/core";


const dir = mkdtempSync(join(tmpdir(), "h6-codex-"));
const stub = join(import.meta.dir, "CodexAppServerStub.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function turn(mode: string, approver: boolean): Promise<{ answer: string; outcome: string; decision: string | null }> {
  const decisionFile = join(dir, `${mode}-${approver}.txt`);
  const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode, decisionFile] });
  const model = new GatewayModel([]);
  const agent = new AiAgent("worker", { model: "x:y", client: model, harness, instructions: "Be brief.", approver: async () => approver } as never);
  const response = await agent.request("clean up", { caller: USER });
  return {
    answer: aiAgentResponseOutputText(response) ?? "",
    outcome: String((response as unknown as { status?: unknown }).status ?? ""),
    decision: existsSync(decisionFile) ? readFileSync(decisionFile, "utf-8") : null,
  };
}

describe("codex over a scripted app-server", () => {
  test("the app server streams last-request usage through the agent event feed", async () => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "runtime"] });
    const agent = new AiAgent("worker", { model: "x:y", client: new GatewayModel([]), harness } as never);
    try {
      const readings = [];
      for await (const event of agent.request("answer", { caller: USER })) {
        if ("kind" in event && event.kind === AiAgentEventKind.RuntimeUpdated) readings.push(event);
      }
      expect(readings).toContainEqual(expect.objectContaining({
        harnessSessionId: "thr_1", update: { kind: "usage", used: 40_500, window: 200_000 },
      }));
    } finally { harness.stop(); }
  }, 10000);

  test.each(["steer", "stale"])("applies only the matching turn/steer acknowledgment (%s)", async mode => {
    const recorded = join(dir, mode + ".json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode, recorded] });
    const agent = new AiAgent("worker", { model: "x:y", client: new GatewayModel([]), harness, approver: async () => false } as never);
    try {
      const run = agent.request("begin", { caller: USER });
      const applied: string[] = [];
      for await (const event of run) {
        if (!("kind" in event)) continue;
        if (event.kind === AiAgentEventKind.ModelRequested) run.inject("focus here", { by: USER, ref: "correction" });
        if (event.kind === AiAgentEventKind.ControlApplied && event.ref) applied.push(event.ref);
      }
      expect(applied).toEqual(mode === "steer" ? ["correction"] : []);
      const response = await run;
      expect(JSON.parse(readFileSync(recorded, "utf8"))).toEqual({
        threadId: "thr_1", expectedTurnId: "turn_1", input: [{ type: "text", text: "focus here" }],
      });
      expect(response.context?.turn.messages.filter(m => JSON.stringify(m.content).includes("focus here"))).toHaveLength(mode === "steer" ? 1 : 0);
    } finally { harness.stop(); }
  }, 10000);

  test.each([CodexModelRouteKind.Account, CodexModelRouteKind.Gateway])("reports quota only on the account route: %s", async kind => {
    const codexRoute = kind === CodexModelRouteKind.Account ? { kind, modelId: "native-one" } : { kind, address: "x:y" };
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "quota"], options: { codexRoute } });
    const readings: number[] = [];
    harness.observeAccountUsage((_runtime, account) => {
      expect(account).toBe("fixture@example.test");
      return usage => readings.push(...usage.windows.map(window => window.usedPercent));
    });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      expect((await agent.request("answer", { caller: USER })).status).toBe("completed");
      expect(readings).toEqual(kind === CodexModelRouteKind.Account ? [42] : []);
    } finally { harness.stop(); }
  }, 20_000);

  test("an unadvertised reasoning choice is refused before a turn starts", async () => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account"], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-two" } } });
    expect(await harness.textSettings("native-two", { reasoning: "high" })).toMatchObject({ code: AiErrorCode.InvalidRequest });
  }, 20_000);
  test.each([
    { requested: "high", sent: "high" },
    { requested: "xhigh", sent: "max" },
    { requested: "max", sent: "max" },
    { requested: "ultra", sent: "ultra" },
    { requested: "persistent", sent: "persistent" },
    { requested: "off", sent: "none" },
    { requested: undefined, sent: undefined },
  ])("account effort $requested reaches turn/start as $sent", async ({ requested, sent }) => {
    const recorded = join(dir, `effort-${requested}.json`);
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      const response = await agent.request("answer", { caller: USER, settings: { generation: { text: { reasoning: requested } } } });
      expect(response.status).toBe("completed");
      expect(JSON.parse(readFileSync(`${recorded}.turn.json`, "utf8")).effort).toBe(sent);
    } finally { harness.stop(); }
  }, 20_000);

  test("account turns bypass gateway settings and send the turn's native model", async () => {
    const recorded = join(dir, "native-thread.json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "initial-native" } } });
    const noGateway = { textSettings: () => { throw new Error("Gateway settings used"); }, resolve: () => { throw new Error("Gateway used"); } };
    try {
      const agent = new AiAgent("worker", { model: "selected-native", client: noGateway, harness, approver: async () => false } as never);
      const response = await agent.request("answer without tools", { caller: USER });
      expect(response.status).toBe("completed");
      expect(JSON.parse(readFileSync(recorded, "utf8"))).toMatchObject({ model: "selected-native", modelProvider: "openai" });
    } finally { harness.stop(); }
  }, 20_000);

  test.each([
    { label: "full access", mode: AiPermissionMode.Bypass, sandbox: CodexSandbox.DangerFullAccess, approvalPolicy: CodexApprovalPolicy.Never },
    { label: "auto", mode: AiPermissionMode.Auto, sandbox: CodexSandbox.WorkspaceWrite, approvalPolicy: CodexApprovalPolicy.OnRequest },
    { label: "manual", mode: AiPermissionMode.Manual, sandbox: CodexSandbox.WorkspaceWrite, approvalPolicy: CodexApprovalPolicy.Untrusted },
    { label: "autonomous", mode: AiPermissionMode.Autonomous, sandbox: CodexSandbox.DangerFullAccess, approvalPolicy: CodexApprovalPolicy.Never },
  ])("a progressive session with $label asks the app-server for $sandbox with approval $approvalPolicy", async ({ label, mode, sandbox, approvalPolicy }) => {
    const recorded = join(dir, `progressive-${label.replace(" ", "-")}.json`);
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "thread", recorded] });
    try {
      const agent = new AiAgent("worker", {
        model: "x:y",
        client: new GatewayModel([]),
        harness,
        instructions: "Be brief.",
        approver: async () => false,
        progressive: true,
        settings: { permissions: { mode } },
      } as never);
      const response = await agent.request("work", { caller: USER });
      expect(response.status).toBe("completed");
    } finally {
      harness.stop();
    }
    expect(JSON.parse(readFileSync(recorded, "utf8"))).toMatchObject({ sandbox, approvalPolicy });
  }, 60_000);

  test("a turn: handshake, streamed text, the answer", async () => {
    const result = await turn("text", true);
    expect(result.answer).toBe("all done");
    expect(result.outcome).toBe("completed");
  }, 60_000);

  test("an oversized current request is refused before Codex receives a turn", async () => {
    const recorded = join(dir, "oversized.json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      const response = await agent.request("word ".repeat(210_000), { caller: USER });
      expect(response.error?.message).toContain("even without history");
      expect(existsSync(recorded + ".turn.json")).toBe(false);
    } finally { harness.stop(); }
  }, 20_000);

  test("a pasted text attachment is inlined in the turn input", async () => {
    const recorded = join(dir, "attachment-turn.json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      agent.resolveFilesWith({
        async resolve(ref, capabilities) {
          if (ref.mediaType === "image/png" && capabilities.input.modalities.has("image")) return storedFileBytesPart(ref, new Uint8Array([1, 2, 3]));
          return storedFileTextPart({ name: "pasted-text.txt", mediaType: ref.mediaType }, "pasted fixture", capabilities);
        },
      });
      const response = await agent.request(
        AiMessageSchema.parse({
          role: AiRole.USER,
          content: [
            { kind: "text", text: "read [pasted-text.txt](attachment:file_1)" },
            { kind: "file", mediaType: "image/png", name: "shot.png", source: { kind: "stored_file", fileId: "shot", sha256: "b".repeat(64) } },
            { kind: "file", mediaType: "text/plain", name: "pasted-text", source: { kind: "stored_file", fileId: "file_1", sha256: "a".repeat(64) } },
          ],
        }),
        { caller: USER },
      );
      expect(response.status).toBe("completed");
      const started = JSON.parse(readFileSync(`${recorded}.turn.json`, "utf8")) as { input: { type: string; text?: string; url?: string }[] };
      expect(started.input[0]?.text).toContain('read pasted-text.txt\n<file name="pasted-text.txt" media_type="text/plain">\npasted fixture\n</file>');
      expect(started.input[0]?.text).not.toContain("](attachment:");
      expect(started.input[1]).toEqual({ type: "image", url: "data:image/png;base64,AQID" });
    } finally {
      harness.stop();
    }
  }, 20_000);
  test.each([
    { mode: "patch", isError: false, says: ["output: applied notes.txt", "--- a/notes.txt"] },
    { mode: "patch-fail", isError: true, says: ["status: failed", "Failed to find expected lines in notes.txt"] },
  ])("a native file change ($mode) reaches the transcript", async ({ mode, isError, says }) => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode] });
    try {
      const agent = new AiAgent("worker", { model: "x:y", client: new GatewayModel([]), harness, instructions: "Be brief.", approver: async () => false } as never);
      const response = await agent.request("patch the notes", { caller: USER });
      expect(response.status).toBe("completed");
      const result = response.output.flatMap((message) => message.content).find((part) => part.kind === "tool_result");
      expect(result?.isError).toBe(isError);
      for (const said of says) {
        expect(result?.output ?? "").toContain(said);
      }
    } finally {
      harness.stop();
    }
  }, 60_000);

  test.each(["signed-out", "api-key"])("%s cannot start a subscription turn", async (mode) => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      const response = await agent.request("answer", { caller: USER });
      expect(response.status).toBe("failed");
    } finally { harness.stop(); }
  }, 20_000);

  const approvals: [string, boolean, string][] = [
    ["a yes is answered accept", true, "accept"],
    ["a no is answered decline", false, "decline"],
  ];
  for (const [name, approver, decision] of approvals) {
    test(name, async () => {
      const result = await turn("approve", approver);
      expect(result.decision).toBe(decision);
    }, 60_000);
  }

  test("a server that dies mid-turn ends the turn failed", async () => {
    const result = await turn("die", true);
    expect(result.outcome).toBe("failed");
  }, 60_000);

  test("the binding starts the app-server", () => {
    expect(new CodexBinding().argv({} as never, {} as never, {})[0]).toBe("app-server");
  });
});

const FakeDeliveryState = {
  Reserved: "reserved",
  Awaiting: "awaiting",
  Accepted: "accepted",
  Released: "released",
  Uncertain: "uncertain",
} as const;
type FakeDeliveryState = (typeof FakeDeliveryState)[keyof typeof FakeDeliveryState];

type FakeAttemptRecord = {
  readonly steer: AiSteer;
  readonly requestId: string;
  readonly attemptId: string;
  readonly turnId: string;
  readonly owner: string;
  state: FakeDeliveryState;
  uncertainty: AiSteerDeliveryUncertainty | null;
  receipt: string | null;
  readonly calls: string[];
};

type FakeDeliveryOptions = {
  reserve?: (steer: AiSteer, index: number) => boolean | void | Promise<boolean | void>;
  beginWrite?: (record: FakeAttemptRecord, receipt?: string | null) => boolean | void | Promise<boolean | void>;
  accept?: (record: FakeAttemptRecord, receipt?: string | null) => boolean | void | Promise<boolean | void>;
  release?: (record: FakeAttemptRecord) => boolean | void | Promise<boolean | void>;
  uncertain?: (record: FakeAttemptRecord, cause: AiSteerDeliveryUncertainty) => boolean | void | Promise<boolean | void>;
};

class FakeSteerDelivery implements IAiSteerDelivery {
  readonly calls: string[] = [];

  readonly attempts: FakeAttemptRecord[] = [];

  private sequence = 0;

  constructor(private readonly options: FakeDeliveryOptions = {}) {}

  async reserve(steer: AiSteer): Promise<IAiSteerDeliveryAttempt | null> {
    const index = this.sequence++;
    const ref = steer.ref ?? "";
    this.calls.push(`reserve:${ref}`);
    const answer = await this.options.reserve?.(steer, index);
    if (answer === false) return null;
    const record: FakeAttemptRecord = {
      steer,
      requestId: ref,
      attemptId: `attempt-${index + 1}`,
      turnId: "turn_1",
      owner: "tester",
      state: FakeDeliveryState.Reserved,
      uncertainty: null,
      receipt: null,
      calls: [],
    };
    this.attempts.push(record);
    return {
      requestId: record.requestId,
      attemptId: record.attemptId,
      turnId: record.turnId,
      owner: record.owner,
      beginWrite: async (receipt) => {
        record.calls.push("beginWrite");
        this.calls.push(`beginWrite:${ref}`);
        const allowed = await this.options.beginWrite?.(record, receipt);
        if (record.state !== FakeDeliveryState.Reserved || allowed === false) return false;
        record.state = FakeDeliveryState.Awaiting;
        record.receipt = receipt ?? null;
        return true;
      },
      receipt: async (receipt) => {
        record.calls.push("receipt");
        this.calls.push(`receipt:${ref}:${receipt}`);
        if (record.state !== FakeDeliveryState.Awaiting || record.receipt !== null || receipt === "") return false;
        record.receipt = receipt;
        return true;
      },
      accept: async (receipt) => {
        record.calls.push("accept");
        this.calls.push(`accept:${ref}`);
        const allowed = await this.options.accept?.(record, receipt);
        if (record.state !== FakeDeliveryState.Awaiting || allowed === false) return false;
        record.state = FakeDeliveryState.Accepted;
        if (receipt !== undefined) record.receipt = receipt;
        return true;
      },
      release: async () => {
        record.calls.push("release");
        this.calls.push(`release:${ref}`);
        const allowed = await this.options.release?.(record);
        if ((record.state !== FakeDeliveryState.Reserved && record.state !== FakeDeliveryState.Awaiting) || allowed === false) {
          return false;
        }
        record.state = FakeDeliveryState.Released;
        return true;
      },
      uncertain: async (cause) => {
        record.calls.push("uncertain");
        this.calls.push(`uncertain:${ref}:${cause}`);
        const allowed = await this.options.uncertain?.(record, cause);
        if ((record.state !== FakeDeliveryState.Reserved && record.state !== FakeDeliveryState.Awaiting) || allowed === false) {
          return false;
        }
        record.state = FakeDeliveryState.Uncertain;
        record.uncertainty = cause;
        return true;
      },
    };
  }
}

type SteerCorrection = { readonly text: string; readonly ref: string; readonly interrupt?: boolean };

type SteerRun = {
  readonly response: Awaited<ReturnType<AiAgent["request"]>>;
  readonly applied: readonly string[];
  readonly requests: readonly { readonly text: string; readonly afterFirstReply: boolean }[];
  readonly recorded: string;
};

type SteerRunOptions = {
  readonly deadline?: number;
  readonly delivery?: IAiSteerDelivery;
  readonly started?: (run: ReturnType<AiAgent["request"]>, recorded: string) => void;
};

async function steerRun(
  mode: string,
  corrections: readonly SteerCorrection[],
  options: SteerRunOptions = {},
): Promise<SteerRun> {
  const recorded = join(dir, `${mode}-${corrections.map((one) => one.ref).join("-")}.jsonl`);
  rmSync(recorded, { force: true });
  const harness = new CodexAppServerHarness({
    cwd: dir,
    command: [process.execPath, stub, mode, recorded],
    ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
  });
  const agent = new AiAgent("worker", {
    model: "x:y",
    client: new GatewayModel([]),
    harness,
    approver: async () => false,
  } as never);
  try {
    const run = agent.request("begin", {
      caller: USER,
      ...(options.delivery === undefined ? {} : { steerDelivery: options.delivery }),
    });
    options.started?.(run, recorded);
    const applied: string[] = [];
    let injected = false;
    for await (const event of run) {
      if (!("kind" in event)) continue;
      if (event.kind === AiAgentEventKind.ModelRequested && !injected) {
        injected = true;
        for (const correction of corrections) {
          run.inject(correction.text, {
            by: USER,
            ref: correction.ref,
            ...(correction.interrupt === undefined ? {} : { interrupt: correction.interrupt }),
          });
        }
      }
      if (event.kind === AiAgentEventKind.ControlApplied && event.ref) applied.push(event.ref);
    }
    const response = await run;
    const requests = existsSync(recorded)
      ? readFileSync(recorded, "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { text: string; afterFirstReply: boolean })
      : [];
    return { response, applied, requests, recorded };
  } finally {
    harness.stop();
  }
}

const mentions = (result: SteerRun, text: string): number =>
  (result.response.context?.turn.messages ?? []).filter((message) => JSON.stringify(message.content).includes(text)).length;

describe("codex steering protocol evidence (R9)", () => {
  test("delayed matching turn/steer success after turn/completed is acknowledged and applied once", async () => {
    const result = await steerRun("late-success", [{ text: "focus here", ref: "correction" }]);
    expect(result.requests.map((one) => one.text)).toEqual(["focus here"]);
    expect(result.applied).toEqual(["correction"]);
    expect(mentions(result, "focus here")).toBe(1);
  }, 30_000);

  test("a rejected turn/steer is not applied and its follower is not sent", async () => {
    const result = await steerRun("rejected", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ]);
    expect(result.requests.map((one) => one.text)).toEqual(["first correction"]);
    expect(result.applied).toEqual([]);
    expect(mentions(result, "first correction")).toBe(0);
    expect(result.response.status).toBe("completed");
  }, 30_000);

  test("a lost turn/steer reply leaves the correction unapplied and the turn settles", async () => {
    const result = await steerRun("lost", [{ text: "focus here", ref: "correction" }]);
    expect(result.requests.map((one) => one.text)).toEqual(["focus here"]);
    expect(result.applied).toEqual([]);
    expect(mentions(result, "focus here")).toBe(0);
    expect(result.response.status).toBe("completed");
  }, 30_000);

  test("a stale turn/steer success after turn/completed is not applied", async () => {
    const result = await steerRun("late-stale", [{ text: "focus here", ref: "correction" }]);
    expect(result.requests.map((one) => one.text)).toEqual(["focus here"]);
    expect(result.applied).toEqual([]);
    expect(mentions(result, "focus here")).toBe(0);
  }, 30_000);

  test("a queued follower is not sent after turn/completed while the in-flight steer is acknowledged once", async () => {
    const result = await steerRun("late-follower", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ]);
    expect(result.requests.map((one) => one.text)).toEqual(["first correction"]);
    expect(result.applied).toEqual(["r1"]);
    expect(mentions(result, "first correction")).toBe(1);
    expect(mentions(result, "second correction")).toBe(0);
  }, 30_000);

  test("a matching reply after the protocol cutoff is ignored and the turn stays completed", async () => {
    const result = await steerRun("late-after-cutoff", [{ text: "focus here", ref: "correction" }]);
    expect(result.requests.map((one) => one.text)).toEqual(["focus here"]);
    expect(result.applied).toEqual([]);
    expect(mentions(result, "focus here")).toBe(0);
    expect(result.response.status).toBe("completed");
  }, 30_000);

  test("an app-server exit during a steer ends failed without waiting for steer settlement", async () => {
    const result = await steerRun("steer-exit", [{ text: "focus here", ref: "correction" }]);
    expect(result.requests.map((one) => one.text)).toEqual(["focus here"]);
    expect(result.applied).toEqual([]);
    expect(result.response.status).toBe("failed");
  }, 30_000);

  test("two quick corrections are sent one at a time and applied in order", async () => {
    const result = await steerRun("ordered", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ]);
    expect(result.requests).toEqual([
      { text: "first correction", afterFirstReply: false },
      { text: "second correction", afterFirstReply: true },
    ]);
    expect(result.applied).toEqual(["r1", "r2"]);
    expect(mentions(result, "first correction")).toBe(1);
    expect(mentions(result, "second correction")).toBe(1);
  }, 30_000);
});

describe("codex steering delivery journal (R9)", () => {
  test("FIFO corrections reserve, begin write and accept in order", async () => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun("ordered", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ], { delivery });
    expect(delivery.calls).toEqual([
      "reserve:r1",
      "beginWrite:r1",
      "accept:r1",
      "reserve:r2",
      "beginWrite:r2",
      "accept:r2",
    ]);
    expect(delivery.attempts.map((attempt) => [attempt.requestId, attempt.state])).toEqual([
      ["r1", FakeDeliveryState.Accepted],
      ["r2", FakeDeliveryState.Accepted],
    ]);
    expect(result.applied).toEqual(["r1", "r2"]);
  }, 30_000);

  test("delayed success after completion accepts before acknowledging and does not reserve a follower", async () => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun("late-follower", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ], { delivery });
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "accept:r1"]);
    expect(delivery.attempts[0]).toMatchObject({ requestId: "r1", state: FakeDeliveryState.Accepted });
    expect(result.applied).toEqual(["r1"]);
  }, 30_000);

  test("a journal accept started before cutoff is joined before closing", async () => {
    const delivery = new FakeSteerDelivery({
      accept: async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_200));
      },
    });
    const result = await steerRun("late-success", [{ text: "focus here", ref: "r1" }], { delivery });
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "accept:r1"]);
    expect(delivery.attempts[0]).toMatchObject({ requestId: "r1", state: FakeDeliveryState.Accepted });
    expect(result.applied).toEqual(["r1"]);
  }, 30_000);

  test("a late reply after cutoff persists deadline uncertainty without accepting", async () => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun("late-after-cutoff", [{ text: "focus here", ref: "r1" }], { delivery });
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "uncertain:r1:deadline"]);
    expect(delivery.attempts[0]).toMatchObject({
      requestId: "r1",
      state: FakeDeliveryState.Uncertain,
      uncertainty: AiSteerDeliveryUncertainty.Deadline,
    });
    expect(result.applied).toEqual([]);
  }, 30_000);

  const denied: readonly (readonly [string, FakeDeliveryOptions, readonly string[], FakeDeliveryState | null])[] = [
    ["a refused reservation", { reserve: () => false }, ["reserve:r1"], null],
    ["a refused write", { beginWrite: () => false }, ["reserve:r1", "beginWrite:r1", "release:r1"], FakeDeliveryState.Released],
  ];
  test.each(denied)("%s blocks FIFO and releases proven-unused input without sending", async (_name, options, calls, state) => {
    const delivery = new FakeSteerDelivery(options);
    const result = await steerRun("steer-none", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ], { delivery });
    expect(delivery.calls).toEqual([...calls]);
    expect(delivery.attempts.map((attempt) => attempt.state)).toEqual(state === null ? [] : [state]);
    expect(result.requests).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(result.response.status).toBe("completed");
  }, 30_000);

  test("an explicit invalid-params turn/steer rejection releases the attempt and never reserves its follower", async () => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun("rejected", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ], { delivery });
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "release:r1"]);
    expect(delivery.attempts[0]).toMatchObject({ requestId: "r1", state: FakeDeliveryState.Released });
    expect(result.applied).toEqual([]);
  }, 30_000);

  const ambiguousRejections: readonly (readonly [string, string, AiSteerDeliveryUncertainty])[] = [
    ["a generic internal server error", "rejected-internal", AiSteerDeliveryUncertainty.AmbiguousWrite],
    ["an unknown server error code", "rejected-unknown", AiSteerDeliveryUncertainty.AmbiguousWrite],
  ];
  test.each(ambiguousRejections)("%s holds delivery uncertain without retry or follower bypass", async (_name, mode, cause) => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun(mode, [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ], { delivery });
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", `uncertain:r1:${cause}`]);
    expect(delivery.attempts[0]).toMatchObject({
      requestId: "r1",
      state: FakeDeliveryState.Uncertain,
      uncertainty: cause,
    });
    expect(result.requests.map((one) => one.text)).toEqual(["first correction"]);
    expect(result.applied).toEqual([]);
    expect(result.response.status).toBe("completed");
  }, 30_000);

  const stops: readonly (readonly [string, FakeDeliveryOptions, readonly string[]])[] = [
    [
      "Stop during reserve",
      { reserve: () => { stopRequested?.(); } },
      ["reserve:r1", "release:r1"],
    ],
    [
      "Stop during beginWrite",
      { beginWrite: () => { stopRequested?.(); return true; } },
      ["reserve:r1", "beginWrite:r1", "release:r1"],
    ],
  ];
  let stopRequested: (() => void) | null = null;
  test.each(stops)("%s releases the unused reservation without sending", async (_name, options, calls) => {
    const delivery = new FakeSteerDelivery(options);
    try {
      const result = await steerRun("steer-none", [{ text: "focus here", ref: "r1" }], {
        delivery,
        started: (run) => { stopRequested = () => { run.cancel("stop now"); }; },
      });
      expect(result.response.status).toBe("canceled");
      expect(delivery.calls).toEqual([...calls]);
      expect(delivery.attempts[0]).toMatchObject({ requestId: "r1", state: FakeDeliveryState.Released });
      expect(result.requests).toEqual([]);
      expect(result.applied).toEqual([]);
    } finally {
      stopRequested = null;
    }
  }, 30_000);

  test("Stop after dispatch persists ambiguous write without acknowledging or sending a follower", async () => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun("steer-wait", [
      { text: "first correction", ref: "r1" },
      { text: "second correction", ref: "r2" },
    ], {
      delivery,
      started: (run, recorded) => {
        void (async () => {
          const deadline = Date.now() + 5_000;
          while (!existsSync(recorded) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          run.cancel("stop now");
        })();
      },
    });
    expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", "uncertain:r1:ambiguous_write"]);
    expect(delivery.attempts[0]).toMatchObject({
      requestId: "r1",
      state: FakeDeliveryState.Uncertain,
      uncertainty: AiSteerDeliveryUncertainty.AmbiguousWrite,
    });
    expect(result.requests.map((one) => one.text)).toEqual(["first correction"]);
    expect(result.applied).toEqual([]);
    expect(result.response.status).toBe("canceled");
  }, 30_000);

  test("dispatched stale success and app-server exit persist uncertainty without acknowledging", async () => {
    const cases: readonly (readonly [string, AiSteerDeliveryUncertainty, "completed" | "failed"])[] = [
      ["late-stale", AiSteerDeliveryUncertainty.AmbiguousWrite, "completed"],
      ["steer-exit", AiSteerDeliveryUncertainty.TerminalExit, "failed"],
    ];
    for (const [mode, cause, status] of cases) {
      const delivery = new FakeSteerDelivery();
      const result = await steerRun(mode, [{ text: "focus here", ref: "r1" }], { delivery });
      expect(delivery.calls).toEqual(["reserve:r1", "beginWrite:r1", `uncertain:r1:${cause}`]);
      expect(delivery.attempts[0]).toMatchObject({
        requestId: "r1",
        state: FakeDeliveryState.Uncertain,
        uncertainty: cause,
      });
      expect(result.applied).toEqual([]);
      expect(result.response.status).toBe(status);
    }
  }, 30_000);

  test("a noninterrupting background correction is deferred without reserve or send and blocks its follower", async () => {
    const delivery = new FakeSteerDelivery();
    const result = await steerRun("steer-none", [
      { text: "background note", ref: "bg", interrupt: false },
      { text: "human correction", ref: "r2" },
    ], { delivery });
    expect(delivery.calls).toEqual([]);
    expect(result.requests).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(result.response.status).toBe("completed");
  }, 30_000);
});
