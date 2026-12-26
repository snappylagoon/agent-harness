import { appendFileSync, writeFileSync } from "node:fs";
import { AcpErrorCode, JsonRpcErrorCode } from "@agent-harness/acp";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("codex-cli 0.178.0");
  process.exit(0);
}
const mode = argv[0] ?? "text";
const decisionFile = argv[1] ?? "";

const send = (message: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const notify = (method: string, params: Record<string, unknown>): void => send({ method, params });
const turn = (status: string): Record<string, unknown> => ({ id: "turn_1", status });
const WAITING_MODES: ReadonlySet<string> = new Set([
  "steer",
  "stale",
  "late-success",
  "late-stale",
  "late-follower",
  "late-after-cutoff",
  "steer-exit",
  "steer-none",
  "steer-wait",
  "rejected",
  "rejected-internal",
  "rejected-unknown",
  "lost",
  "ordered",
]);
let steerCount = 0;
let firstReplied = false;
const complete = (): void => notify("turn/completed", { threadId: "thr_1", turn: turn("completed") });

let buffer = "";
const answers = new Map<number, (message: Record<string, unknown>) => void>();

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (line.trim() !== "") void handle(JSON.parse(line) as Record<string, unknown>);
  }
});

async function handle(message: Record<string, unknown>): Promise<void> {
  const id = message.id as number | undefined;
  if (typeof message.method !== "string") {
    answers.get(id as number)?.(message);
    return;
  }
  switch (message.method) {
    case "initialize":
      return send({ id, result: { userAgent: "stub" } });
    case "account/read":
      return send({ id, result: { account: mode === "signed-out" ? null : { type: mode === "api-key" ? "apiKey" : "chatgpt", email: "fixture@example.test" } } });
    case "account/rateLimits/read":
      return send({ id, result: { rateLimits: { planType: "pro", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: null }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: null } } } });
    case "model/list":
      if (mode === "known-limits") return send({ id, result: { data: [{ id: "known", model: "gpt-6-luna", displayName: "GPT-6-Luna", isDefault: true, supportedReasoningEfforts: [] }], nextCursor: null } });
      return send({ id, result: (message.params as { cursor?: string }).cursor === undefined
        ? { data: [{ id: "first", model: "native-one", displayName: "Native one", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: mode === "malformed-reasoning" ? [{}] : ["none", "low", "medium", "high", "max", "ultra", "persistent"].map(reasoningEffort => ({ reasoningEffort, description: "Fixture effort" })) }, { id: "hidden", hidden: true }], nextCursor: "page-two" }
        : { data: [{ id: "duplicate", model: "native-one" }, { id: "native-two" }], nextCursor: "page-two" } });
    case "thread/start":
      if (mode === "account" || mode === "thread") writeFileSync(decisionFile, JSON.stringify(message.params));
      return send({ id, result: { thread: { id: "thr_1" } } });
    case "turn/steer": {
      if (mode === "steer" || mode === "stale") {
        writeFileSync(decisionFile, JSON.stringify(message.params));
        send({ id, result: { turnId: mode === "stale" ? "other" : "turn_1" } });
        return await run();
      }
      const input = (message.params as { input?: { text?: string }[] } | undefined)?.input ?? [];
      const text = input[0]?.text ?? "";
      steerCount += 1;
      appendFileSync(decisionFile, `${JSON.stringify({ text, afterFirstReply: firstReplied })}\n`);
      switch (mode) {
        case "late-success":
          complete();
          setTimeout(() => send({ id, result: { turnId: "turn_1" } }), 150);
          return;
        case "late-stale":
          complete();
          setTimeout(() => send({ id, result: { turnId: "other" } }), 150);
          return;
        case "late-follower":
          if (steerCount === 1) {
            complete();
            setTimeout(() => {
              firstReplied = true;
              send({ id, result: { turnId: "turn_1" } });
            }, 150);
          } else {
            send({ id, result: { turnId: "turn_1" } });
          }
          return;
        case "late-after-cutoff":
          complete();
          setTimeout(() => send({ id, result: { turnId: "turn_1" } }), 2_400);
          return;
        case "steer-exit":
          process.stderr.write("stub: exit during steer\n");
          process.exit(3);
          return;
        case "rejected":
          setTimeout(() => send({ id, error: { code: JsonRpcErrorCode.InvalidParams, message: "turn not active" } }), 20);
          setTimeout(complete, 180);
          return;
        case "rejected-internal":
          setTimeout(() => send({ id, error: { code: JsonRpcErrorCode.InternalError, message: "internal server failure" } }), 20);
          setTimeout(complete, 180);
          return;
        case "rejected-unknown":
          setTimeout(() => send({ id, error: { code: AcpErrorCode.RequestCancelled, message: "ambiguous server failure" } }), 20);
          setTimeout(complete, 180);
          return;
        case "lost":
          setTimeout(complete, 80);
          return;
        case "ordered":
          setTimeout(() => {
            if (steerCount === 1) firstReplied = true;
            send({ id, result: { turnId: "turn_1" } });
            if (steerCount === 2) setTimeout(complete, 30);
          }, steerCount === 1 ? 80 : 20);
          return;
        default:
          return;
      }
    }
    case "turn/start":
      if (mode === "account") writeFileSync(`${decisionFile}.turn.json`, JSON.stringify(message.params));
      send({ id, result: { turn: turn("inProgress") } });
      if (WAITING_MODES.has(mode)) {
        notify("item/agentMessage/delta", { threadId: "thr_1", turnId: "turn_1", itemId: "msg_1", delta: "starting " });
        if (mode === "steer-none") setTimeout(complete, 200);
        return;
      }
      return await run();
    default:
      return;
  }
}

async function run(): Promise<void> {
  notify("turn/started", { threadId: "thr_1", turn: turn("inProgress") });
  if (mode === "quota") {
    const { CodexQuietNotification } = await import("@agent-harness/harnesses/codex/Protocol");
    notify(CodexQuietNotification.RateLimitsUpdated, { rateLimits: { limitId: "unrelated", primary: { usedPercent: 99 } } });
    notify(CodexQuietNotification.RateLimitsUpdated, { rateLimits: { limitId: "codex", primary: { usedPercent: 42, windowDurationMins: 300 } } });
  }
  if (mode === "die") {
    process.stderr.write("stub: fatal\n");
    process.exit(3);
  }
  if (mode === "approve") {
    const command = { id: "cmd_1", type: "commandExecution", command: "rm notes.txt", cwd: ".", status: "inProgress" };
    notify("item/started", { threadId: "thr_1", turnId: "turn_1", item: command });
    const reply = new Promise<Record<string, unknown>>((resolve) => answers.set(100, resolve));
    send({ id: 100, method: "item/commandExecution/requestApproval", params: { itemId: "cmd_1", threadId: "thr_1", turnId: "turn_1", command: "rm notes.txt" } });
    const answered = await reply;
    const decision = (answered.result as { decision?: string } | undefined)?.decision ?? "none";
    writeFileSync(decisionFile, decision);
    const status = decision === "accept" ? "completed" : "declined";
    notify("item/completed", { threadId: "thr_1", turnId: "turn_1", item: { ...command, status, aggregatedOutput: "", exitCode: status === "completed" ? 0 : null } });
  }
  if (mode === "patch" || mode === "patch-fail") {
    const change = { path: "notes.txt", kind: { type: "update" }, diff: "--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-old\n+new" };
    const patch = { id: "patch_1", type: "fileChange", status: "inProgress", changes: [change] };
    notify("item/started", { threadId: "thr_1", turnId: "turn_1", item: patch });
    if (mode === "patch-fail") {
      notify("item/completed", { threadId: "thr_1", turnId: "turn_1", item: { ...patch, status: "failed", error: { message: "Failed to find expected lines in notes.txt" } } });
    } else {
      notify("item/fileChange/outputDelta", { threadId: "thr_1", turnId: "turn_1", itemId: "patch_1", delta: "applied notes.txt" });
      notify("item/completed", { threadId: "thr_1", turnId: "turn_1", item: { ...patch, status: "completed" } });
    }
  }
  notify("item/agentMessage/delta", { threadId: "thr_1", turnId: "turn_1", itemId: "msg_1", delta: "all " });
  notify("item/agentMessage/delta", { threadId: "thr_1", turnId: "turn_1", itemId: "msg_1", delta: "done" });
  notify("item/completed", { threadId: "thr_1", turnId: "turn_1", item: { id: "msg_1", type: "agentMessage", text: "all done" } });
  // A turn with two requests: each reports its own prompt as `last` and the thread's growing sum as `total`.
  for (let request = 1; request <= 2; request += 1) {
    const prompt = request * 40_000;
    const response = request * 500;
    const last = { totalTokens: 40_500, inputTokens: 40_000, cachedInputTokens: 10_000, outputTokens: 500, reasoningOutputTokens: 0 };
    const total = { totalTokens: prompt + response, inputTokens: prompt, cachedInputTokens: request * 10_000, outputTokens: response, reasoningOutputTokens: 0 };
    notify("thread/tokenUsage/updated", {
      threadId: "thr_1",
      turnId: "turn_1",
      tokenUsage: { last, total, modelContextWindow: 200_000 },
    });
  }
  notify("turn/completed", { threadId: "thr_1", turn: turn("completed") });
}
