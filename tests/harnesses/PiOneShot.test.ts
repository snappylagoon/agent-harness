import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { AiMessageSchema, AiRole } from "@agent-harness/core";
import { CliHarness } from "@agent-harness/agent/harness/cli/index";
import type { IAiCliBinding } from "@agent-harness/agent/harness/cli/Harness";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { PiBinding } from "@agent-harness/harnesses";
import { ADAPTER } from "@agent-harness/harnesses/bindings/Pi";
import { agentContext, user } from "../agent/EngineSupport";
import { servicesOf } from "../agent/harnessSupport";

const dir = mkdtempSync(join(tmpdir(), "pi-oneshot-"));
const stub = join(dir, "pi-stub.ts");
const record = join(dir, "record.jsonl");

// A scripted Pi JSON-mode child: it reads one prompt to EOF, records its invocation,
// and emits the recorded session header, tool call/result, text delta and settlement.
writeFileSync(
  stub,
  `import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log("1.3.0");
  process.exit(0);
}
const stdin = await Bun.stdin.text();
appendFileSync(process.env.PI_RECORD!, JSON.stringify({ argv, stdin, image: argv.some(arg => arg.startsWith("@")) ? await Bun.file(argv.at(-1).slice(1)).size : null }) + "\\n");
const USAGE = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
const call = { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "notes.txt" } };
const first = { role: "assistant", content: [call], model: "stub-model", usage: USAGE, stopReason: "toolUse", timestamp: 1 };
const last = { role: "assistant", content: [{ type: "text", text: "read it" }], model: "stub-model", usage: USAGE, stopReason: "stop", timestamp: 2 };
const lines = [
  { type: "session", version: 3, id: "pi-session-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "." },
  { type: "agent_start" },
  { type: "turn_start" },
  { type: "message_start", message: { ...first, content: [] } },
  { type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 0 }, message: { ...first, content: [{ ...call, arguments: {} }] } },
  { type: "message_end", message: first },
  { type: "tool_execution_start", toolCallId: "tc-1", toolName: "read", args: call.arguments },
  { type: "tool_execution_end", toolCallId: "tc-1", toolName: "read", result: { content: [{ type: "text", text: "file says hi" }] }, isError: false },
  { type: "turn_end" },
  { type: "turn_start" },
  { type: "message_start", message: { ...last, content: [] } },
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "read it" }, message: last },
  { type: "message_end", message: last },
  { type: "turn_end" },
  { type: "agent_end", messages: [first, last] },
  { type: "agent_settled", aborted: false },
];
for (const line of lines) console.log(JSON.stringify(line));
`,
  "utf-8",
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const contextFor = (text: string) => agentContext([user("m1", text)], { turnLength: 1 });

describe("Pi JSON mode stays one-shot", () => {
  test("the binding offers no writable stdin frames", () => {
    const binding: IAiCliBinding = new PiBinding();
    expect(binding.inputFrames).toBeUndefined();
  });

  const argvCases: readonly (readonly [string, Record<string, unknown>, readonly string[]])[] = [
    [
      "no persisted session",
      {},
      ["--mode", "json", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "-p"],
    ],
    [
      "a persisted session with an id",
      { persist: true, sessionId: "11111111-1111-4111-8111-111111111111" },
      ["--mode", "json", "--session-id", "11111111-1111-4111-8111-111111111111", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "-p"],
    ],
    [
      "a persisted session with a resume id",
      { persist: true, resume: "22222222-2222-4222-8222-222222222222" },
      ["--mode", "json", "--session-id", "22222222-2222-4222-8222-222222222222", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "-p"],
    ],
    [
      "a persisted session with thinking",
      { persist: true, thinking: "high" },
      ["--mode", "json", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--thinking", "high", "-p"],
    ],
  ];
  test.each(argvCases)("%s is an argv one-shot", (_name, options, expected) => {
    expect(new PiBinding().argv({} as never, {} as never, options)).toEqual([...expected]);
  });

  const hostCases: readonly (readonly [string, readonly string[], readonly string[]])[] = [
    ["with a tool", ["read"], ["-e", join(dir, basename(ADAPTER)), "--tools", "read"]],
    ["with no tools", [], ["-e", join(dir, basename(ADAPTER)), "--no-tools"]],
  ];
  test.each(hostCases)("the extension is passed as an explicit extension %s", (_name, tools, expected) => {
    const argv = new PiBinding().hostArgv({
      config: "",
      allowed: [],
      approvalTool: null,
      directory: dir,
      url: "http://127.0.0.1:1",
      token: "fixture-token",
      tools,
      commandRules: [],
    });
    expect(argv).toEqual([...expected]);
    expect(existsSync(join(dir, basename(ADAPTER)))).toBe(true);
    expect(readFileSync(join(dir, basename(ADAPTER)), "utf-8")).toBe(readFileSync(ADAPTER, "utf-8"));
  });

  test("a scripted Pi JSON child takes the whole prompt to EOF and emits one completed turn", async () => {
    const binding = new PiBinding();
    const harness = new CliHarness(binding, {
      cwd: dir,
      command: [process.execPath, stub],
      env: { PI_RECORD: record },
      options: { tools: ["read"], allowed: ["read"] },
    });
    try {
      const signals: AiHarnessSignal[] = [];
      for await (const signal of harness.signals(contextFor("read the notes"), await servicesOf())) {
        signals.push(signal);
      }
      const invoked = JSON.parse(readFileSync(record, "utf-8").trim()) as { argv: string[]; stdin: string };
      expect(invoked.stdin).toContain("read the notes");
      expect(invoked.argv).toContain("--mode");
      expect(invoked.argv).toContain("json");
      expect(invoked.argv).toContain("--no-session");
      expect(invoked.argv).toContain("-p");
      expect(invoked.argv).not.toContain("rpc");
      expect(invoked.argv).toContain("-e");
      expect(invoked.argv).toContain("--tools");
      expect(invoked.argv).toContain("read");
      const end = signals.at(-1) as Extract<AiHarnessSignal, { signal: "harness_end" }>;
      expect(end.status).toBe("completed");
      expect(signals.some((signal) => signal.signal === "model_finished" && JSON.stringify(signal.generation.message.content).includes("read it"))).toBe(true);
    } finally {
      harness.stop();
    }
  }, 30_000);

  test("Pi can read an image during the turn and the temporary file is removed afterwards", async () => {
    const path = join(dir, "image.json");
    const harness = new CliHarness(new PiBinding(), { cwd: dir, command: [process.execPath, stub], env: { PI_RECORD: path } });
    const ctx = agentContext([AiMessageSchema.parse({ role: AiRole.USER, id: "u1", content: [
      { kind: "text", text: "describe" },
      { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array([1, 2, 3]) } },
    ] })], { turnLength: 1 });
    try {
      for await (const _ of harness.signals(ctx, await servicesOf())) {}
      const call = JSON.parse(readFileSync(path, "utf8"));
      expect(call.image).toBe(3);
      expect(existsSync(call.argv.at(-1).slice(1))).toBe(false);
    } finally {
      harness.stop();
    }
  });

  test("two turns are two one-shot children with the same persisted session id", async () => {
    const sessionId = "33333333-3333-4333-8333-333333333333";
    const harness = new CliHarness(new PiBinding(), {
      cwd: dir,
      command: [process.execPath, stub],
      env: { PI_RECORD: record },
      options: { persist: true, sessionId, tools: ["read"], allowed: ["read"] },
    });
    try {
      rmSync(record, { force: true });
      for (const text of ["first prompt", "second prompt"]) {
        for await (const _signal of harness.signals(contextFor(text), await servicesOf())) {
          // consume every signal
        }
      }
      const records = readFileSync(record, "utf-8").trim().split("\n").map((line) => JSON.parse(line) as { argv: string[]; stdin: string });
      expect(records).toHaveLength(2);
      expect(records[0]?.stdin).toContain("first prompt");
      expect(records[1]?.stdin).toContain("second prompt");
      for (const one of records) {
        expect(one.argv).toContain("--session-id");
        expect(one.argv).toContain(sessionId);
        expect(one.argv).not.toContain("--no-session");
      }
    } finally {
      harness.stop();
    }
  }, 30_000);
});
