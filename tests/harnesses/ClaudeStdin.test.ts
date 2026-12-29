import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiMessageSchema, AiRole } from "@agent-harness/core";
import { AiPermissionMode, AiShellProfile, AiToolAccess } from "@agent-harness/agent";
import { CliHarness } from "@agent-harness/agent/harness/cli/index";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import { AGHA_MCP_SERVER } from "@agent-harness/core/McpNames";
import { ClaudeCodeBinding } from "@agent-harness/harnesses";
import {
  CLAUDE_STREAM_INPUT_EVIDENCE,
  ClaudePromptUuidEcho,
  ClaudeSessionMode,
  claudeSessionIdentity,
  claudeStreamInputEvidence,
  isClaudeUuid,
  type ClaudeStreamInputEvidence,
  type ClaudeStreamInputTrust,
} from "@agent-harness/harnesses/bindings/ClaudeCode";
import { agentContext, user } from "../agent/EngineSupport";
import { servicesOf } from "../agent/harnessSupport";

const STUB = join(import.meta.dir, "ClaudeStreamStub.ts");
const TEMP = mkdtempSync(join(tmpdir(), "claude-stream-"));
const UUID_FRESH = "11111111-1111-4111-8111-111111111111";
const UUID_RESUME = "22222222-2222-4222-8222-222222222222";

let sequence = 0;
const nextPath = (label: string): string => join(TEMP, `${++sequence}-${label}`);

afterAll(() => {
  try {
    rmSync(TEMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Windows can hold a temp file for a moment after the child exits; it is not under test.
  }
});

// Every mode with the synthetic scripted child is evidence only for this test fixture,
// never recorded Claude CLI support. Production evidence stays empty.
const SYNTHETIC_VERSION = "2.1.0-synthetic";
const SYNTHETIC_ROW: ClaudeStreamInputEvidence = {
  versions: [SYNTHETIC_VERSION],
  sessions: [ClaudeSessionMode.Fresh, ClaudeSessionMode.Resume, ClaudeSessionMode.Ephemeral],
  promptUuidEcho: ClaudePromptUuidEcho.Replay,
};
const FRESH_ROW: ClaudeStreamInputEvidence = {
  versions: [SYNTHETIC_VERSION],
  sessions: [ClaudeSessionMode.Fresh],
  promptUuidEcho: ClaudePromptUuidEcho.Result,
};
const RESUME_ROW: ClaudeStreamInputEvidence = {
  versions: [SYNTHETIC_VERSION],
  sessions: [ClaudeSessionMode.Resume],
  promptUuidEcho: ClaudePromptUuidEcho.Replay,
};

const trustOf = (evidence: readonly ClaudeStreamInputEvidence[] = [SYNTHETIC_ROW], version: string = SYNTHETIC_VERSION): ClaudeStreamInputTrust => ({
  version,
  evidence,
});

const bindingWith = (overrides: Partial<ClaudeStreamInputEvidence> = {}, version: string = SYNTHETIC_VERSION): ClaudeCodeBinding =>
  new ClaudeCodeBinding(AGHA_MCP_SERVER, trustOf([{ ...SYNTHETIC_ROW, ...overrides }], version));

const bindingWithRows = (
  evidence: readonly ClaudeStreamInputEvidence[],
  version: string = SYNTHETIC_VERSION,
): ClaudeCodeBinding => new ClaudeCodeBinding(AGHA_MCP_SERVER, trustOf(evidence, version));

const emptyContext = (): AiAgentContext =>
  ({ budget: { maxSteps: null, maxCostUsd: null }, turn: { spend: { costUsd: null } } }) as unknown as AiAgentContext;

const stepWith = (overrides: { readonly permissions?: unknown; readonly toolAccess?: unknown } = {}): IAiHarnessServices =>
  ({ permissions: overrides.permissions ?? null, toolAccess: overrides.toolAccess }) as unknown as IAiHarnessServices;

const permissionsOf = (mode: AiPermissionMode, extra: Record<string, unknown> = {}) => AiPermissionSettingsSchema.parse({ mode, ...extra });

const valueAfter = (argv: readonly string[], flag: string): string | undefined => {
  const index = argv.indexOf(flag);
  return index < 0 ? undefined : argv[index + 1];
};

const oneShotArgv = (sessionArgs: readonly string[], tools = "Read"): string[] => [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  ...sessionArgs,
  "--strict-mcp-config",
  "--permission-mode",
  "default",
  "--setting-sources",
  "user",
  "--tools",
  tools,
];

type StubRecord = {
  readonly argv?: string[];
  readonly stdin?: string;
  readonly frames?: string[];
  readonly eof?: boolean;
  readonly echoedUuid?: string;
  readonly sessionId?: string;
};

async function runStub(input: {
  readonly mode: string;
  readonly label: string;
  readonly binding?: ClaudeCodeBinding;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly stateDir?: boolean;
  readonly prompt?: string;
  readonly image?: boolean;
}): Promise<{ readonly signals: AiHarnessSignal[]; readonly record: StubRecord; readonly harness: CliHarness }> {
  const recordPath = nextPath(`${input.label}.json`);
  const stateDir = input.stateDir === true ? nextPath(`${input.label}-state`) : null;
  const configDir = nextPath(input.label + "-claude");
  if (typeof input.options?.resume === "string") {
    const projects = join(configDir, "projects", "fixture");
    mkdirSync(projects, { recursive: true });
    writeFileSync(join(projects, input.options.resume + ".jsonl"), "");
  }
  const harness = new CliHarness(input.binding ?? bindingWith(), {
    cwd: TEMP,
    command: [process.execPath, STUB, input.mode],
    env: { CLAUDE_STREAM_STUB_RECORD: recordPath, CLAUDE_CONFIG_DIR: configDir },
    deadline: 10,
    stateDir,
    options: { ...(input.options ?? {}) },
  });
  const context = agentContext([input.image ? AiMessageSchema.parse({ role: AiRole.USER, id: "u1", content: [
      { kind: "text", text: "describe" },
      { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array([1, 2, 3]) } },
    ] }) : user("u1", input.prompt ?? "synthetic prompt marker")], { turnLength: 1 });
  const signals: AiHarnessSignal[] = [];
  try {
    for await (const signal of harness.signals(context, await servicesOf())) {
      signals.push(signal);
    }
  } finally {
    harness.stop();
  }
  const record = JSON.parse(readFileSync(recordPath, "utf-8")) as StubRecord;
  return { signals, record, harness };
}

const endOf = (signals: readonly AiHarnessSignal[]) =>
  signals.at(-1) as Extract<AiHarnessSignal, { signal: "harness_end" }>;

const hasText = (signals: readonly AiHarnessSignal[], text: string): boolean =>
  signals.some((signal) => signal.signal === "model_finished" && JSON.stringify(signal.generation.message.content).includes(text));

describe("Claude Code stream-json evidence and session identity", () => {
  test.each([
    ["ephemeral", { tools: ["Read"] }, ["--no-session-persistence"]],
    ["fresh persisted", { persist: true, sessionId: UUID_FRESH, tools: ["Read"] }, ["--session-id", UUID_FRESH]],
    ["resume persisted", { persist: true, resume: UUID_RESUME, tools: ["Read"] }, ["--resume", UUID_RESUME]],
  ] as const)("without recorded evidence the %s invocation stays one-shot", (_name, options, sessionArgs) => {
    expect(CLAUDE_STREAM_INPUT_EVIDENCE).toEqual([]);
    expect(claudeStreamInputEvidence(SYNTHETIC_VERSION, ClaudeSessionMode.Ephemeral)).toBeNull();
    const binding = new ClaudeCodeBinding();
    expect(binding.argv(emptyContext(), stepWith(), options)).toEqual(oneShotArgv(sessionArgs));
    expect(binding.inputFrames(emptyContext(), stepWith(), "hello", options)).toBeNull();
    const trustedButUnrecorded = new ClaudeCodeBinding(AGHA_MCP_SERVER, trustOf([], SYNTHETIC_VERSION));
    expect(trustedButUnrecorded.inputFrames(emptyContext(), stepWith(), "hello", options)).toBeNull();
    const trustedWithProductionEvidence = new ClaudeCodeBinding(AGHA_MCP_SERVER, { version: SYNTHETIC_VERSION });
    expect(trustedWithProductionEvidence.inputFrames(emptyContext(), stepWith(), "hello", options)).toBeNull();
  });

  test.each([
    ["persisted fresh without a session id", SYNTHETIC_VERSION, SYNTHETIC_ROW, { persist: true, tools: ["Read"] }],
    ["persisted fresh with an invalid session id", SYNTHETIC_VERSION, SYNTHETIC_ROW, { persist: true, sessionId: "not-a-uuid", tools: ["Read"] }],
    ["persisted resume with an invalid session id", SYNTHETIC_VERSION, SYNTHETIC_ROW, { persist: true, resume: "not-a-uuid", tools: ["Read"] }],
    ["a mode the evidence does not cover", SYNTHETIC_VERSION, FRESH_ROW, { persist: true, resume: UUID_RESUME, tools: ["Read"] }],
    ["no recorded version", SYNTHETIC_VERSION, { ...SYNTHETIC_ROW, versions: [] }, { tools: ["Read"] }],
    [
      "an unknown prompt-UUID echo",
      SYNTHETIC_VERSION,
      { ...SYNTHETIC_ROW, sessions: [ClaudeSessionMode.Ephemeral], promptUuidEcho: "unknown" as never },
      { tools: ["Read"] },
    ],
    ["mismatched exact trusted version", "2.1.9", SYNTHETIC_ROW, { tools: ["Read"] }],
    ["trusted version prefix is not exact", "2.1.", SYNTHETIC_ROW, { tools: ["Read"] }],
    ["trusted version case differs", "2.1.0-SYNTHETIC", SYNTHETIC_ROW, { tools: ["Read"] }],
    ["absent trusted version", null, SYNTHETIC_ROW, { tools: ["Read"] }],
    ["empty trusted version", "", SYNTHETIC_ROW, { tools: ["Read"] }],
  ] as const)("%s stays one-shot", (_name, trustedVersion, row, options) => {
    const binding = new ClaudeCodeBinding(
      AGHA_MCP_SERVER,
      trustedVersion === null ? null : { version: trustedVersion, evidence: [row as ClaudeStreamInputEvidence] },
    );
    expect(binding.inputFrames(emptyContext(), stepWith(), "hello", options)).toBeNull();
    expect(binding.argv(emptyContext(), stepWith(), options)).not.toContain("--input-format");
  });

  const evidenceCases: readonly (readonly [
    string,
    string | null | undefined,
    ClaudeSessionMode,
    readonly ClaudeStreamInputEvidence[],
    ClaudeStreamInputEvidence | null,
  ])[] = [
    ["exact version and mode in the same row", SYNTHETIC_VERSION, ClaudeSessionMode.Fresh, [SYNTHETIC_ROW], SYNTHETIC_ROW],
    ["one mode from its same-version row", SYNTHETIC_VERSION, ClaudeSessionMode.Fresh, [FRESH_ROW, RESUME_ROW], FRESH_ROW],
    ["another mode from its same-version row", SYNTHETIC_VERSION, ClaudeSessionMode.Resume, [FRESH_ROW, RESUME_ROW], RESUME_ROW],
    ["mode missing from every same-version row", SYNTHETIC_VERSION, ClaudeSessionMode.Ephemeral, [FRESH_ROW, RESUME_ROW], null],
    ["mode only under a different version", SYNTHETIC_VERSION, ClaudeSessionMode.Resume, [FRESH_ROW, { ...RESUME_ROW, versions: ["9.9.9"] }], null],
    ["prefix version does not match", "2.1.", ClaudeSessionMode.Fresh, [FRESH_ROW], null],
    ["newer version does not match an earlier row", "2.1.1", ClaudeSessionMode.Fresh, [FRESH_ROW], null],
    ["case differs", "2.1.0-SYNTHETIC", ClaudeSessionMode.Fresh, [FRESH_ROW], null],
    ["empty version", "", ClaudeSessionMode.Fresh, [FRESH_ROW], null],
    ["absent version", null, ClaudeSessionMode.Fresh, [FRESH_ROW], null],
    ["undefined version", undefined, ClaudeSessionMode.Fresh, [FRESH_ROW], null],
    [
      "a row with an invalid session mode is unusable",
      SYNTHETIC_VERSION,
      ClaudeSessionMode.Fresh,
      [{ ...FRESH_ROW, sessions: [ClaudeSessionMode.Fresh, "bogus" as never] }],
      null,
    ],
  ];
  test.each(evidenceCases)("claudeStreamInputEvidence: %s", (_name, version, mode, rows, expected) => {
    expect(claudeStreamInputEvidence(version, mode, rows)).toBe(expected);
  });

  test("a multi-version evidence row matches only an exact version in its list", () => {
    const multi: ClaudeStreamInputEvidence = { ...FRESH_ROW, versions: ["2.1.0", "2.1.9"] };
    expect(claudeStreamInputEvidence("2.1.9", ClaudeSessionMode.Fresh, [multi])).toBe(multi);
    expect(claudeStreamInputEvidence("2.1.8", ClaudeSessionMode.Fresh, [multi])).toBeNull();
  });

  test.each([
    ["fresh", { persist: true, sessionId: UUID_FRESH, tools: ["Read"] }, true],
    ["resume", { persist: true, resume: UUID_RESUME, tools: ["Read"] }, true],
    ["ephemeral", { tools: ["Read"] }, false],
  ] as const)("multiple rows for one version stream only the mode held by a matching row (%s)", (_name, options, streamed) => {
    const binding = bindingWithRows([FRESH_ROW, RESUME_ROW]);
    expect(binding.inputFrames(emptyContext(), stepWith(), "hello", options) !== null).toBe(streamed);
    expect(binding.argv(emptyContext(), stepWith(), options).includes("--input-format")).toBe(streamed);
  });

  test("user options never supply or change the trusted CLI version", () => {
    const spoof = {
      tools: ["Read"],
      version: SYNTHETIC_VERSION,
      cliVersion: SYNTHETIC_VERSION,
      claudeVersion: SYNTHETIC_VERSION,
      resolvedVersion: SYNTHETIC_VERSION,
      streamInput: { version: SYNTHETIC_VERSION, evidence: [SYNTHETIC_ROW] },
      trust: { version: SYNTHETIC_VERSION, evidence: [SYNTHETIC_ROW] },
      evidence: [SYNTHETIC_ROW],
    };
    const untrusted = new ClaudeCodeBinding();
    expect(untrusted.inputFrames(emptyContext(), stepWith(), "hello", spoof)).toBeNull();
    expect(untrusted.argv(emptyContext(), stepWith(), spoof)).toEqual(oneShotArgv(["--no-session-persistence"]));

    const wrongVersion = bindingWithRows([SYNTHETIC_ROW], "2.1.9");
    expect(wrongVersion.inputFrames(emptyContext(), stepWith(), "hello", spoof)).toBeNull();
    expect(wrongVersion.argv(emptyContext(), stepWith(), spoof)).not.toContain("--input-format");

    const trusted = bindingWithRows([SYNTHETIC_ROW], SYNTHETIC_VERSION);
    const mixed = { ...spoof, version: "9.9.9", cliVersion: "9.9.9", claudeVersion: "9.9.9", resolvedVersion: "9.9.9" };
    expect(trusted.inputFrames(emptyContext(), stepWith(), "hello", mixed)).not.toBeNull();
    expect(trusted.argv(emptyContext(), stepWith(), mixed)).toContain("--input-format");
  });

  test.each([
    ["ephemeral", {}, { mode: ClaudeSessionMode.Ephemeral }],
    ["fresh", { persist: true, sessionId: UUID_FRESH }, { mode: ClaudeSessionMode.Fresh, sessionId: UUID_FRESH }],
    ["fresh snake case", { persist: true, session_id: UUID_FRESH }, { mode: ClaudeSessionMode.Fresh, sessionId: UUID_FRESH }],
    ["resume", { persist: true, resume: UUID_RESUME }, { mode: ClaudeSessionMode.Resume, sessionId: UUID_RESUME }],
    [
      "resume wins over a session id",
      { persist: true, resume: UUID_RESUME, sessionId: UUID_FRESH },
      { mode: ClaudeSessionMode.Resume, sessionId: UUID_RESUME },
    ],
    ["ephemeral ignores an id", { sessionId: UUID_FRESH }, { mode: ClaudeSessionMode.Ephemeral }],
    ["missing fresh id", { persist: true }, null],
    ["invalid fresh id", { persist: true, sessionId: "not-a-uuid" }, null],
    ["invalid resume id", { persist: true, resume: "not-a-uuid" }, null],
  ] as const)("claudeSessionIdentity: %s", (_name, options, expected) => {
    expect(claudeSessionIdentity(options)).toEqual(expected);
  });

  test.each([
    [UUID_FRESH, true],
    ["not-a-uuid", false],
    ["11111111111141118111111111111111", false],
    ["11111111-1111-4111-8111-11111111111z", false],
  ] as const)("isClaudeUuid(%s)", (value, expected) => {
    expect(isClaudeUuid(value)).toBe(expected);
  });

  test.each([
    ["fresh", { persist: true, sessionId: UUID_FRESH, tools: ["Read"] }, ["--session-id", UUID_FRESH], UUID_FRESH],
    ["resume", { persist: true, resume: UUID_RESUME, tools: ["Read"] }, ["--resume", UUID_RESUME], UUID_RESUME],
    ["ephemeral", { tools: ["Read"] }, ["--no-session-persistence"], null],
    [
      "resume with a session id",
      { persist: true, resume: UUID_RESUME, sessionId: UUID_FRESH, tools: ["Read"] },
      ["--resume", UUID_RESUME],
      UUID_RESUME,
    ],
  ] as const)("synthetic replay evidence frames the %s prompt with its matching argv", (_name, options, sessionArgs, frameSessionId) => {
    const binding = bindingWith({ promptUuidEcho: ClaudePromptUuidEcho.Replay });
    const argv = binding.argv(emptyContext(), stepWith(), options);
    expect(argv).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--replay-user-messages",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      ...sessionArgs,
      "--strict-mcp-config",
      "--permission-mode",
      "default",
      "--setting-sources",
      "user",
      "--tools",
      "Read",
    ]);
    const frames = binding.inputFrames(emptyContext(), stepWith(), "hello prompt", options);
    expect(frames).not.toBeNull();
    const raw = frames?.[0];
    expect(typeof raw).toBe("string");
    expect(raw).not.toContain("\n");
    const frame = JSON.parse(raw ?? "{}") as Record<string, unknown>;
    expect(frame).toMatchObject({
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "text", text: "hello prompt" }] },
    });
    expect(isClaudeUuid(String(frame.uuid))).toBe(true);
    if (frameSessionId === null) {
      expect("session_id" in frame).toBe(false);
    } else {
      expect(frame.session_id).toBe(frameSessionId);
    }
  });

  test.each([
    [ClaudePromptUuidEcho.Result, false],
    [ClaudePromptUuidEcho.Results, false],
    [ClaudePromptUuidEcho.Replay, true],
  ] as const)("prompt-UUID echo %s sets replay argv only when it relies on replay", (promptUuidEcho, replay) => {
    const binding = bindingWith({ promptUuidEcho });
    const argv = binding.argv(emptyContext(), stepWith(), { tools: ["Read"] });
    expect(valueAfter(argv, "--input-format")).toBe("stream-json");
    expect(argv.includes("--replay-user-messages")).toBe(replay);
  });

  test("every initial prompt frame gets a fresh uuid and keeps one JSON line", () => {
    const binding = bindingWith();
    const prompt = 'line one\n"quoted" line two';
    const frames = [1, 2].map(() => binding.inputFrames(emptyContext(), stepWith(), prompt, { tools: ["Read"] }));
    const rows = frames.map((one) => {
      expect(one).not.toBeNull();
      const raw = one?.[0] ?? "";
      expect(raw).not.toContain("\n");
      return JSON.parse(raw) as Record<string, unknown>;
    });
    expect(rows.every((row) => isClaudeUuid(String(row.uuid)))).toBe(true);
    expect(new Set(rows.map((row) => row.uuid)).size).toBe(2);
    expect((rows[0]?.message as { content: { text: string }[] }).content[0]?.text).toBe(prompt);
  });

  test.each([
    ["manual", null, undefined, "default"],
    ["auto", permissionsOf(AiPermissionMode.Auto), undefined, "acceptEdits"],
    ["bypass", permissionsOf(AiPermissionMode.Bypass), undefined, "bypassPermissions"],
    ["autonomous", permissionsOf(AiPermissionMode.Manual, { autonomous: true }), undefined, "bypassPermissions"],
    ["read-only tool access", null, AiToolAccess.Read, "default"],
    ["read-only shell profile", permissionsOf(AiPermissionMode.Bypass, { shellProfile: AiShellProfile.ReadOnly }), undefined, "default"],
  ] as const)("streaming argv preserves the %s permission mode, tools, limits and model", (_name, permissions, toolAccess, expectedMode) => {
    const context = { budget: { maxSteps: 7, maxCostUsd: 2 }, turn: { spend: { costUsd: 0.5 } } } as unknown as AiAgentContext;
    const step = stepWith({ permissions, toolAccess });
    const options = { tools: ["Read", "Bash"], persist: true, sessionId: UUID_FRESH, model: "claude-sonnet-4-5" };
    const oneShot = new ClaudeCodeBinding().argv(context, step, options);
    const streaming = bindingWith().argv(context, step, options);
    expect(streaming).toEqual(expect.arrayContaining(oneShot));
    expect(streaming).toContain("--input-format");
    expect(streaming).toContain("--replay-user-messages");
    expect(valueAfter(streaming, "--permission-mode")).toBe(expectedMode);
    expect(valueAfter(streaming, "--tools")).toBe("Read,Bash");
    expect(valueAfter(streaming, "--max-turns")).toBe("7");
    expect(valueAfter(streaming, "--max-budget-usd")).toBe("1.50");
    expect(valueAfter(streaming, "--model")).toBe("claude-sonnet-4-5");
    expect(valueAfter(streaming, "--session-id")).toBe(UUID_FRESH);
  });
});

describe("Claude Code synthetic scripted stream child (not verified CLI support)", () => {
  test.each([
    [
      "fresh",
      { sessionId: UUID_FRESH },
      ["--session-id", UUID_FRESH],
      UUID_FRESH,
      ["--resume", "--no-session-persistence"],
    ],
    [
      "resume",
      { resume: UUID_RESUME },
      ["--resume", UUID_RESUME],
      UUID_RESUME,
      ["--session-id", "--no-session-persistence"],
    ],
    ["ephemeral", {}, ["--no-session-persistence"], null, ["--session-id", "--resume"]],
  ] as const)(
    "a scripted %s child reads one stream frame, emits a terminal result and waits for EOF before exit",
    async (_name, session, sessionArgs, frameSessionId, absent) => {
      const { signals, record, harness } = await runStub({
        mode: "text",
        label: `stream-${_name}`,
        stateDir: frameSessionId !== null,
        options: { tools: ["Read"], allowed: ["Read"], ...session },
      });
      expect(record.eof).toBe(true);
      const argv = record.argv ?? [];
      expect(argv.slice(0, 2)).toEqual(["text", "-p"]);
      expect(valueAfter(argv, "--input-format")).toBe("stream-json");
      expect(argv).toContain("--replay-user-messages");
      expect(valueAfter(argv, "--output-format")).toBe("stream-json");
      expect(argv).toContain("--verbose");
      expect(argv).toContain("--include-partial-messages");
      for (const flag of absent) {
        expect(argv).not.toContain(flag);
      }
      expect(argv).toContain(sessionArgs[0]);
      if (sessionArgs.length > 1) {
        expect(valueAfter(argv, sessionArgs[0])).toBe(sessionArgs[1]);
      }
      expect(valueAfter(argv, "--tools")).toBe("Read");
      expect(valueAfter(argv, "--permission-mode")).toBe("default");
      expect(valueAfter(argv, "--mcp-config")).toBeTruthy();
      const frames = record.frames ?? [];
      expect(frames).toHaveLength(1);
      const frame = JSON.parse(frames[0] ?? "{}") as Record<string, unknown>;
      expect(frame).toMatchObject({
        type: "user",
        parent_tool_use_id: null,
        message: { role: "user", content: [{ type: "text" }] },
      });
      expect((frame.message as { content: { text: string }[] }).content[0]?.text).toContain("synthetic prompt marker");
      const frameUuid = String(frame.uuid);
      expect(isClaudeUuid(frameUuid)).toBe(true);
      expect(record.echoedUuid).toBe(frameUuid);
      if (frameSessionId === null) {
        expect("session_id" in frame).toBe(false);
      } else {
        expect(frame.session_id).toBe(frameSessionId);
      }
      expect(endOf(signals)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
      expect(hasText(signals, "synthetic stream answer")).toBe(true);
      expect(harness.unrecognised).toEqual([]);
    },
    20_000,
  );

  test("streaming preserves tool use, tool results, allowed tools and host MCP argv", async () => {
    const { signals, record } = await runStub({
      mode: "tools",
      label: "tools",
      stateDir: true,
      options: { tools: ["Read"], allowed: ["Read"], sessionId: UUID_FRESH },
    });
    const argv = record.argv ?? [];
    expect(valueAfter(argv, "--input-format")).toBe("stream-json");
    expect(valueAfter(argv, "--tools")).toBe("Read");
    expect(valueAfter(argv, "--allowedTools")).toBe("Read");
    expect(valueAfter(argv, "--permission-mode")).toBe("default");
    expect(valueAfter(argv, "--mcp-config")).toBeTruthy();
    expect(record.eof).toBe(true);
    expect(signals.find((signal) => signal.signal === "tool_started")).toMatchObject({ signal: "tool_started", toolUseId: "toolu_1" });
    const ended = signals.find((signal) => signal.signal === "tool_ended");
    expect(ended).toMatchObject({ signal: "tool_ended", toolUseId: "toolu_1", outcome: { kind: "completed" } });
    expect(JSON.stringify(ended)).toContain("file says hi");
    expect(hasText(signals, "stream says hi")).toBe(true);
    expect(endOf(signals)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
  }, 20_000);

  test("a scripted error result still closes stdin on the terminal result and maps the failure", async () => {
    const { signals, record } = await runStub({
      mode: "error",
      label: "error-result",
      stateDir: true,
      options: { tools: ["Read"], sessionId: UUID_FRESH },
    });
    expect(record.eof).toBe(true);
    const end = endOf(signals);
    expect(end.status).toBe(AiTurnOutcome.Failed);
    expect(end.error).toMatchObject({ code: "cli_error_during_execution" });
    expect(end.error?.message).toContain("synthetic failure");
  }, 20_000);

  test("a scripted process exit without a result reports cli_no_result with stderr", async () => {
    const { signals, record } = await runStub({
      mode: "die",
      label: "die",
      stateDir: true,
      options: { tools: ["Read"], sessionId: UUID_FRESH },
    });
    expect(record.eof).toBe(false);
    expect(record.frames).toHaveLength(1);
    expect(valueAfter(record.argv ?? [], "--input-format")).toBe("stream-json");
    const end = endOf(signals);
    expect(end.status).toBe(AiTurnOutcome.Failed);
    expect(end.error).toMatchObject({ code: "cli_no_result" });
    expect(end.error?.message).toContain("stub: fatal");
    expect(end.error?.message).toContain("exit code 2");
  }, 20_000);

  test("Claude receives one image frame followed by EOF", async () => {
    const { record } = await runStub({ binding: new ClaudeCodeBinding(), mode: "oneshot-text", label: "image", image: true });
    expect(valueAfter(record.argv ?? [], "--input-format")).toBe("stream-json");
    expect(JSON.parse(record.stdin ?? "").message.content[1]).toEqual({
      type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" },
    });
  });

  test("the production Claude binding through CliHarness stays one-shot", async () => {
    const { signals, record } = await runStub({
      mode: "oneshot-text",
      label: "production-oneshot",
      stateDir: true,
      binding: new ClaudeCodeBinding(),
      options: {
        tools: ["Read"],
        allowed: ["Read"],
        sessionId: UUID_FRESH,
        version: SYNTHETIC_VERSION,
        cliVersion: SYNTHETIC_VERSION,
        claudeVersion: SYNTHETIC_VERSION,
        resolvedVersion: SYNTHETIC_VERSION,
        streamInput: { version: SYNTHETIC_VERSION, evidence: [SYNTHETIC_ROW] },
      },
    });
    const argv = record.argv ?? [];
    expect(argv).not.toContain("--input-format");
    expect(argv).not.toContain("--replay-user-messages");
    expect(valueAfter(argv, "--session-id")).toBe(UUID_FRESH);
    expect(valueAfter(argv, "--tools")).toBe("Read");
    expect(record.stdin).toContain("synthetic prompt marker");
    expect(record.stdin).not.toContain('"type":"user"');
    expect(endOf(signals)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
    expect(hasText(signals, "one-shot stream answer")).toBe(true);
  }, 20_000);

  test("spoofed user options cannot enable a mismatched trusted version", async () => {
    const { signals, record } = await runStub({
      mode: "oneshot-text",
      label: "spoofed-options-oneshot",
      stateDir: true,
      binding: bindingWithRows([SYNTHETIC_ROW], "2.1.9"),
      options: {
        tools: ["Read"],
        allowed: ["Read"],
        sessionId: UUID_FRESH,
        version: SYNTHETIC_VERSION,
        cliVersion: SYNTHETIC_VERSION,
        claudeVersion: SYNTHETIC_VERSION,
        resolvedVersion: SYNTHETIC_VERSION,
        streamInput: { version: SYNTHETIC_VERSION, evidence: [SYNTHETIC_ROW] },
      },
    });
    const argv = record.argv ?? [];
    expect(argv).not.toContain("--input-format");
    expect(valueAfter(argv, "--session-id")).toBe(UUID_FRESH);
    expect(record.stdin).toContain("synthetic prompt marker");
    expect(endOf(signals)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
  }, 20_000);

  test("an unverified persisted session identity falls back to one-shot", async () => {
    const { signals, record } = await runStub({
      mode: "oneshot-text",
      label: "invalid-session-oneshot",
      stateDir: true,
      options: { tools: ["Read"], allowed: ["Read"], sessionId: "not-a-uuid" },
    });
    const argv = record.argv ?? [];
    expect(argv).not.toContain("--input-format");
    expect(valueAfter(argv, "--session-id")).toBe("not-a-uuid");
    expect(record.stdin).toContain("synthetic prompt marker");
    expect(endOf(signals)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
  }, 20_000);
});
