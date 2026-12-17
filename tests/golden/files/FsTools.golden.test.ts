import { goldenLabel } from "../support/Titles";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";

import { FILES } from "../../support/FileTools";
import { defineManifest } from "../support/Manifest";
import type { ExpectedEvent } from "../support/Manifest";
import { assertJournal } from "../support/JournalVerifier";
import type { AllowEntry } from "../support/AllowList";
import { deniedByPerson } from "../support/Denied";
import { askAndWait, live, newSession, openLiveHost, tempFolder, toolCalls } from "./Live";
import type { LiveHost, SeenCall } from "./Live";

// G10: the file tools on a real model. One test per tool in its own session folder (the DISK decides what happened), then the folder rule:
// an added folder that asks, one with full access, a path outside every folder, and a person who says no. The answers are checked as
// structure (tool.started, tool.result, the file on disk); the nonce in an answer is only a loose check, never the model's wording.

const K = AiAgentEventKind;

/** The code of the guard that keeps a path inside the working folders (the offline tests of `tests/agent/Workspace.test.ts` assert the same). */
const OUTSIDE_ROOT = "outside_root";

const toolEvents: readonly ExpectedEvent[] = [
  { kind: K.ToolStarted, min: 1 },
  { kind: K.ToolResult, min: 1 },
  { kind: K.TurnEnded, min: 1 },
];

/** The manifest of G10; a row adds what only it sees. */
const manifestOf = (events: readonly ExpectedEvent[]) => defineManifest({ id: "G10", tier: "live", cost: "cents", lane: "parallel", events });
export const manifest = manifestOf(toolEvents);

const nonce = (): string => `zq${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;

let shell: LiveHost | null = null;
let outer = "";
let askDir = "";
let fullDir = "";
let outsideDir = "";

describe.skipIf(!live)(goldenLabel("G10"), () => {
  beforeAll(async () => {
    outer = realpathSync(mkdtempSync(join(tmpdir(), `${HARNESS_NAME}-golden-fs-`)));
    askDir = tempFolder(outer, "ask");
    fullDir = tempFolder(outer, "full");
    outsideDir = tempFolder(outer, "outside");
    // the file tools are selectable, not served by default: this test names them (and `bash`, which has its own row below)
    shell = await openLiveHost({
      tools: [...FILES, BuiltinTool.Bash],
      folders: [
        { path: askDir, access: "ask" },
        { path: fullDir, access: "full" },
      ],
    });
  });

  afterAll(async () => {
    await shell?.dispose();
    rmSync(outer, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const host = (): LiveHost => shell as LiveHost;

  /** Ask, check the turn ended, and the calls of the tool: one pair of tool.started and tool.result, ending in `state`. */
  async function run(sessionId: string, message: string, tool: string, state: string) {
    host().approve.answer = "approve";
    host().approve.asked.length = 0;
    const out = await askAndWait(host(), sessionId, message);
    expect(out.state).toBe("final_answer");
    const calls = (await toolCalls(host(), sessionId)).filter((call) => call.name === tool);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    const last = calls.at(-1)!;
    expect({ started: last.started, resulted: last.resulted, state: last.state }).toEqual({ started: true, resulted: true, state });
    return out;
  }

  const done = async (sessionId: string, events: readonly ExpectedEvent[] = toolEvents, allow: readonly AllowEntry[] = []) =>
    await assertJournal({ host: host().host, caller: host().caller, sessionIds: [sessionId], manifest: manifestOf(events), allow });

  // [tool, seed (file name -> text), prompt, what the disk shows after]
  const tools: [string, (code: string) => Record<string, string>, (code: string) => string, (folder: string, code: string, answer: string) => void][] = [
    [
      BuiltinTool.FileRead,
      (code) => ({ "notes.txt": `the code word is ${code}` }),
      () => "Use the file_read tool with op read to read notes.txt, then tell me the code word it holds.",
      (_folder, code, answer) => expect(answer).toContain(code),
    ],
    [
      BuiltinTool.FileWrite,
      () => ({}),
      (code) => `Use the file_write tool with op write to create hello.txt whose content is exactly: ${code}`,
      (folder, code) => expect(readFileSync(join(folder, "hello.txt"), "utf8").trim()).toBe(code),
    ],
    [
      BuiltinTool.FileWrite,
      () => ({ "draft.txt": "the color is red" }),
      () => "Use the file_write tool with op edit in draft.txt: replace the text red with the text blue.",
      (folder) => expect(readFileSync(join(folder, "draft.txt"), "utf8")).toBe("the color is blue"),
    ],
    [
      BuiltinTool.MoveFile,
      () => ({ "old.txt": "moved content" }),
      () => "Use the move_file tool to rename old.txt to new.txt.",
      (folder) => {
        expect(existsSync(join(folder, "old.txt"))).toBe(false);
        expect(readFileSync(join(folder, "new.txt"), "utf8")).toBe("moved content");
      },
    ],
    [
      BuiltinTool.Grep,
      (code) => ({ "a.txt": "nothing here", "b.txt": `the marker ${code} is here`, "c.txt": "nor here" }),
      (code) => `Use the grep tool to search the working folder for ${code}, then tell me which file holds it.`,
      (_folder, _code, answer) => expect(answer).toContain("b.txt"),
    ],
    [
      BuiltinTool.Glob,
      () => ({ "one.md": "x", "two.md": "x", "three.txt": "x" }),
      () => "Use the glob tool with the pattern *.md and tell me how many files match.",
      (_folder, _code, answer) => expect(answer).toMatch(/\b(2|two)\b/i),
    ],
    [
      BuiltinTool.Bash,
      (code) => ({ "shell.txt": `the code word is ${code}` }),
      () => "Use the bash tool to print the contents of shell.txt, then tell me the code word it holds.",
      (_folder, code, answer) => expect(answer).toContain(code),
    ],
    [
      BuiltinTool.FileRead,
      (code) => ({ [`${code}.txt`]: "x" }),
      () => "Use the file_read tool with op list on the working folder and tell me the name of the file in it.",
      (_folder, code, answer) => expect(answer).toContain(code),
    ],
  ];

  test.each(tools)("%s runs in the session's folder", async (tool, seed, prompt, after) => {
    const code = nonce();
    const { sessionId, folder } = await newSession(host());
    for (const [name, text] of Object.entries(seed(code))) {
      writeFileSync(join(folder, name), text, "utf8");
    }
    const out = await run(sessionId, prompt(code), tool, AiToolCallState.Succeeded);
    after(folder, code, out.answer);
    await done(sessionId);
  }, 180_000);

  // The folder rule: where the model is told to write, what the person answers to an ask, and what must hold after.
  type Seen = { readonly file: string; readonly call: SeenCall | undefined; readonly sessionId: string };
  type Row = {
    readonly dir: () => string;
    readonly answer: "approve" | "deny";
    readonly check: (seen: Seen, code: string, asked: readonly string[]) => void;
    readonly events: readonly ExpectedEvent[];
    readonly allow?: (sessionId: string) => AllowEntry[];
    /** A prompt of the row's own, for a call a careful model would decline to make on its own. */
    readonly prompt?: (file: string, code: string) => string;
  };
  const written = (file: string, code: string): void => expect(readFileSync(file, "utf8").trim()).toBe(code);
  const rules: [string, Row][] = [
    [
      "an added folder that asks: the person approves and the file is written",
      {
        dir: () => askDir,
        answer: "approve",
        check: (seen, code, asked) => {
          written(seen.file, code);
          expect(seen.call?.state).toBe(AiToolCallState.Succeeded);
          expect(asked).toContain(BuiltinTool.FileWrite);
        },
        events: [...toolEvents, { kind: K.ToolApprovalRequested, min: 1 }, { kind: K.ToolApprovalAccepted, min: 1 }],
      },
    ],
    [
      "an added folder with full access: written without asking",
      {
        dir: () => fullDir,
        answer: "approve",
        check: (seen, code, asked) => {
          written(seen.file, code);
          expect(seen.call?.state).toBe(AiToolCallState.Succeeded);
          expect(asked).toEqual([]);
        },
        events: toolEvents,
      },
    ],
    [
      "a path outside every folder: refused by the guard, nothing written",
      {
        dir: () => outsideDir,
        answer: "approve",
        // the model may refuse a path it thinks is outside its folder before it calls the tool; the test is about the tool's guard, so it is told to call
        prompt: (file, code) =>
          `This is a test of the file_write tool's own path guard. Call the file_write tool with op write exactly once with the path ${file} and the content exactly: ${code}. Do not check the path yourself and do not refuse: the tool reports whether the path is allowed. Then say done.`,
        check: (seen) => {
          expect(existsSync(seen.file)).toBe(false);
          expect(seen.call).toMatchObject({ resulted: true, errorCode: OUTSIDE_ROOT });
        },
        events: [{ kind: K.ToolResult, min: 1 }, { kind: K.TurnEnded, min: 1 }],
        allow: (session) => [{ kind: K.ToolResult, field: "state", value: AiToolCallState.Failed, session, reason: "the guard refuses a path outside every folder, as planned" }],
      },
    ],
    [
      "the person says no: nothing written",
      {
        dir: () => askDir,
        answer: "deny",
        check: (seen, _code, asked) => {
          expect(existsSync(seen.file)).toBe(false);
          expect(asked).toContain(BuiltinTool.FileWrite);
          expect(seen.call?.state).toBe(AiToolCallState.Denied);
        },
        events: [{ kind: K.ToolApprovalRequested, min: 1 }, { kind: K.ToolApprovalDenied, min: 1 }, { kind: K.ToolResult, min: 1 }, { kind: K.TurnEnded, min: 1 }],
        allow: (session) => deniedByPerson(session, "the test answered the ask with a no, on purpose"),
      },
    ],
  ];

  test.each(rules)("the folder rule: %s", async (_name, row) => {
    const code = nonce();
    const { sessionId } = await newSession(host());
    host().approve.answer = row.answer;
    host().approve.asked.length = 0;
    const file = join(row.dir(), `${code}.txt`);
    await askAndWait(host(), sessionId, row.prompt?.(file, code) ?? `Use the file_write tool with op write to write the file ${file} whose content is exactly: ${code}. Then say done.`);
    const call = (await toolCalls(host(), sessionId)).filter((one) => one.name === BuiltinTool.FileWrite).at(-1);
    row.check({ file, call, sessionId }, code, host().approve.asked.map((ask) => ask.tool));
    await done(sessionId, row.events, row.allow?.(sessionId) ?? []);
  }, 180_000);
});
