import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ASPECT_IDS } from "@agent-harness/core/operations/Names";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { defineManifest } from "../support/Manifest";
import { LIVE_TEST_MS, bounded, kindOf, liveSuite, settleDelegations, waitDelegationsSettled, waitFor, withHarness } from "./HarnessHost";
import type { Harness, HarnessOptions, TraceEvent } from "./HarnessHost";

/**
 * G20b: three sub-agent profiles (explorer, builder, reviewer) work on a real open repository (lukeed/mri, MIT) pinned to one commit and
 * cloned once per run into a temp folder, which is the session's working folder. Asserts structure only: the child sessions and their
 * parent link, the tools each profile called, the files git says changed, and the journal verifier over every session. The model's
 * wording is not asserted, except a named file and symbol of the explorer (checked against the real file) and the reviewer's VERDICT line.
 */

export const G20B_MANIFEST = defineManifest({
  id: "G20b",
  tier: "live",
  lane: "parallel",
  cost: "cents",
  events: [
    { kind: SessionEventKind.SessionCreated, min: 2 },
    { kind: AiAgentEventKind.ToolResult, min: 1 },
    { kind: AiAgentEventKind.TurnEnded, min: 2 },
  ],
});

const REPO = "https://github.com/lukeed/mri";
/** The commit every run works on (the HEAD of the repository when the test was written). */
export const MRI_COMMIT = "62b9ce4f25e1f7b476c99858c20882d86c010085";
const SOURCE = "src/index.js";
const TURN_MS = 180_000;
const PROGRESS_MS = 20_000;
const READ_ONLY = new Set(["read_file", "list_files"]);
const WRITES = new Set(["write_file", "edit_file"]);
/** Added lines of the builder's change: a comment of a few lines. */
const MAX_ADDED_LINES = 8;

const EXPLORER =
  "version: 1\nagent: explorer\ndescription: Finds where something is implemented in the working folder (read-only)\ninstructions: You only read. Look with list_files (for a folder, including .) and read_file (only for a file, never for a folder), never change anything. Reply with at most 4 lines, giving the relative path of the file and the function, variable or line numbers that implement what you were asked.\ntools: { enabled: [read_file, list_files] }\n";
const BUILDER =
  "version: 1\nagent: builder\ndescription: Makes one small, bounded change to a file of the working folder\ninstructions: Read the file, make exactly the change you are asked for with edit_file (one call), change nothing else, then reply done with the file name.\ntools: { enabled: [read_file, list_files, edit_file] }\n";
const REVIEWER =
  "version: 1\nagent: reviewer\ndescription: Reviews a file of the working folder (read-only)\ninstructions: You only read. Read the file you are asked about with read_file. Your reply has exactly this shape and nothing else. First line is VERDICT with either approve or changes after the colon. Second line is the word FILE, a colon and the relative path of the file you reviewed. Then at most 3 lines starting with a dash.\ntools: { enabled: [read_file, list_files] }\n";

const LEAD_INSTRUCTIONS =
  "You are a lead. You never read, search or write files yourself: you hand each task to the sub-agent tools named agent_* (agent_explorer, agent_builder, agent_reviewer), call exactly the one asked for with a full brief, never ask the user a question (the task is complete as given: pick the sensible reading and go), then end your turn: a delegation runs in the background and its result arrives later.";
const LEAD = `version: 1\nagent: lead\ndescription: Hands each task to a sub-agent\ninstructions: ${JSON.stringify(LEAD_INSTRUCTIONS)}\ntools: { enabled: [] }\ndelegates: [explorer, builder, reviewer]\n`;

// ── the clone: once per run ─────────────────────────────────────────────────────

type Git = { readonly ok: boolean; readonly out: string };

function git(cwd: string, ...args: string[]): Git {
  const run = Bun.spawnSync(["git", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
  return { ok: run.exitCode === 0, out: run.stdout.toString().trimEnd() };
}

let parent = "";
let clone = "";
let unavailable: string | undefined;

beforeAll(() => {
  if (process.env["LIVE"] !== "1") {
    return;
  }
  parent = mkdtempSync(join(tmpdir(), `${HARNESS_NAME}-golden-g20b-`));
  clone = join(parent, "mri");
  const started = Date.now();
  const cloned = git(parent, "clone", "--quiet", REPO, clone);
  if (!cloned.ok) {
    unavailable = `git or the network clone of ${REPO} is not available`;
  } else if (!git(clone, "checkout", "--quiet", MRI_COMMIT).ok) {
    unavailable = `commit ${MRI_COMMIT} is not in the clone of ${REPO}`;
  }
  console.log(unavailable === undefined ? `G20b: cloned ${REPO} at ${MRI_COMMIT} in ${((Date.now() - started) / 1000).toFixed(1)} s` : `G20b SKIPPED: ${unavailable}`);
});

afterAll(() => {
  if (parent !== "") {
    rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

/** Back to the pinned commit with a clean tree (no network). */
function resetClone(): void {
  git(clone, "reset", "--hard", "--quiet", MRI_COMMIT);
  git(clone, "clean", "-fdq");
}

const options = (): HarnessOptions => ({
  id: "G20b",
  agents: { lead: LEAD, explorer: EXPLORER, builder: BUILDER, reviewer: REVIEWER },
  boxRoot: clone,
  builtinTools: ["read_file", "write_file", "edit_file", "list_files"],
});

/** A session of the chat type with its background aspects (title, memory, ...) off: they are other tests' subject, and a model that returns an invalid extract must not fail this one. */
async function newQuietSession(h: Harness): Promise<string> {
  const operations = Object.fromEntries(ASPECT_IDS.map((id) => [id, { enabled: false }]));
  await h.host.updateSessionTypeSettings({ caller: h.caller, code: "chat", config: { operations } as never });
  return (await h.host.createSession({ caller: h.caller, agent: "lead" })).session.id;
}

// ── helpers ─────────────────────────────────────────────────────────────────────

type Call = { name?: string; input?: unknown; result?: unknown };
const callOf = (event: TraceEvent): Call | undefined => event.e["call"] as Call | undefined;

/** The names of the tools a session called, in order. */
const toolsCalled = (events: readonly TraceEvent[]): string[] =>
  events.filter((event) => kindOf(event) === AiAgentEventKind.ToolResult).map((event) => callOf(event)?.name ?? "");

/** What a sub-agent answered: the text of its last model reply. */
function finalText(events: readonly TraceEvent[]): string {
  const generated = events.filter((event) => kindOf(event) === AiAgentEventKind.ModelGenerated).at(-1);
  const content = ((generated?.e["generation"] as { message?: { content?: { kind?: string; text?: string }[] } } | undefined)?.message?.content ?? []) as { kind?: string; text?: string }[];
  return content.filter((part) => part.kind === "text").map((part) => part.text ?? "").join("\n");
}

type Delegated = { readonly kidId: string; readonly kidEvents: readonly TraceEvent[]; readonly text: string };

/** One lead turn that delegates to `profile`: checks the new child session hangs from that turn and returns it with what it returned. */
async function delegate(h: Harness, sessionId: string, profile: string, message: string, known: Set<string>): Promise<Delegated> {
  // the answerer runs until the child has ended: its approvals (the builder's write) are raised after the lead's turn is over
  const stop = h.autoAnswer(sessionId);
  try {
    return await delegateOnce(h, sessionId, profile, message, known);
  } finally {
    stop();
  }
}

async function delegateOnce(h: Harness, sessionId: string, profile: string, message: string, known: Set<string>): Promise<Delegated> {
  const started = Date.now();
  console.log(`G20b lead turn ${profile} started`);
  let state = "starting the turn";
  const tick = setInterval(() => console.log(`G20b lead turn ${profile} ${Math.round((Date.now() - started) / 1000)}s: ${state}`), PROGRESS_MS);
  try {
    const turnId = (await bounded(`G20b lead turn ${profile}`, TURN_MS, h.host.startTurn({ caller: h.caller, sessionId, message: `${message} I am away and cannot answer questions: do not use ask_user_question, just call the sub-agent.` }))).turn?.id ?? "";
    // the turn is detached: the child session appears while it runs
    state = "waiting for the child session";
    const fresh = await waitFor(`G20b ${profile} child session`, async () => {
      const kids = (await h.host.listSubAgentSessions({ caller: h.caller, sessionId })).filter((kid) => !known.has(kid.id));
      state = `waiting for the child session; lead turns ${(await h.host.listTurns({ caller: h.caller, sessionId })).items.map((turn) => `${turn.id.slice(0, 6)}:${turn.state}`).join(" ")}`;
      return kids.length > 0 ? kids : undefined;
    }, TURN_MS, 500);
    expect(fresh).toHaveLength(1);
    const kid = fresh[0]!;
    known.add(kid.id);
    expect(kid).toMatchObject({ parentSessionId: sessionId, parentTurnId: turnId });
    // the delegation runs in the background: wait for the child's turn to end
    state = "waiting for the child turn to end";
    const kidEvents = await waitFor(`G20b ${profile} child turn`, async () => {
      const events = await h.events(kid.id);
      return events.some((event) => kindOf(event) === AiAgentEventKind.TurnEnded) ? events : undefined;
    }, TURN_MS, 1_000);
    expect((kidEvents.find((event) => kindOf(event) === SessionEventKind.SessionCreated)?.e ?? {})).toMatchObject({ parentSessionId: sessionId, parentTurnId: turnId });
    // the result is delivered to the lead as a continuation turn (started detached, so the host runs it): let it end before the next message
    await waitDelegationsSettled(h, sessionId, known.size, `G20b ${profile}`, TURN_MS, (text) => {
      state = text;
    });
    console.log(`G20b ${profile} child ended, lead idle after ${Math.round((Date.now() - started) / 1000)}s`);
    return { kidId: kid.id, kidEvents, text: finalText(kidEvents) };
  } finally {
    clearInterval(tick);
  }
}

/** The reply's VERDICT lines: exactly one is the contract; its value is the model's judgement. */
const verdictLines = (text: string): string[] => text.split("\n").filter((line) => /VERDICT:\s*(approve|changes)/i.test(line));

const REVIEW_ASK = (what: string): string =>
  `Use agent_reviewer to review ${SOURCE}: ${what} Tell the reviewer to reply in its fixed shape: a first line VERDICT: approve or VERDICT: changes, a second line FILE: and the path, then at most 3 dash lines. Report its verdict.`;

liveSuite("G20b sub-agents on a real repository (mri)", () => {
  test(
    "explorer finds the negated-flag code read-only, builder adds a comment, reviewer reviews it",
    async () => {
      if (unavailable !== undefined) {
        console.log(`G20b SKIPPED: ${unavailable}`);
        return;
      }
      resetClone();
      await withHarness(options(), async (h) => {
        const sessionId = await newQuietSession(h);
        const known = new Set<string>();

        // 1. explorer: read-only, leaves the clone untouched, names a real file and a symbol that is in it
        const explorer = await delegate(h, sessionId, "explorer", "Use agent_explorer to find where the parser handles negated flags such as --no-flag (and boolean flags). Report the file and the code it named.", known);
        const explored = toolsCalled(explorer.kidEvents);
        expect(explored.length).toBeGreaterThan(0);
        expect(explored.every((name) => READ_ONLY.has(name))).toBe(true);
        expect(git(clone, "status", "--porcelain").out).toBe("");
        const named = [...explorer.text.matchAll(/[\w./-]+\.(?:js|ts|md|json)\b/g)].map((m) => m[0]).filter((path) => existsSync(join(clone, path)));
        expect(named).toContain(SOURCE);
        const source = readFileSync(join(clone, SOURCE), "utf8");
        const symbols = ["no-", "toVal", "opts.boolean", "out[name] = false"].filter((symbol) => explorer.text.includes(symbol) && source.includes(symbol));
        expect(symbols.length).toBeGreaterThan(0);

        // 2. builder: one bounded change, only the intended file, only comment lines, still valid JavaScript
        const builder = await delegate(h, sessionId, "builder", `Use agent_builder to add a short comment (one to three lines starting with //) above the function toArr in ${SOURCE}, saying what it does. Nothing else may change.`, known);
        const writes = toolsCalled(builder.kidEvents).filter((name) => WRITES.has(name));
        expect(writes).toHaveLength(1);
        expect(h.approvals.filter((ask) => WRITES.has(ask.tool))).toHaveLength(1);
        expect(git(clone, "diff", "--name-only").out.split(/\r?\n/)).toEqual([SOURCE]);
        const [added, removed] = git(clone, "diff", "--numstat").out.split(/\s+/).map(Number);
        expect(added).toBeGreaterThan(0);
        expect(added).toBeLessThanOrEqual(MAX_ADDED_LINES);
        expect(removed).toBe(0);
        const addedLines = git(clone, "diff", "-U0").out.split(/\r?\n/).filter((line) => line.startsWith("+") && !line.startsWith("+++"));
        expect(addedLines.every((line) => /^\+\s*(\/\/|\/\*|\*)/.test(line))).toBe(true);
        expect(git(clone, "status", "--porcelain").out.split(/\r?\n/)).toEqual([` M ${SOURCE}`]);
        expect(() => new Bun.Transpiler({ loader: "js" }).transformSync(readFileSync(join(clone, SOURCE), "utf8"))).not.toThrow();

        // 3. reviewer: read-only, one VERDICT line, names the changed file
        const reviewer = await delegate(h, sessionId, "reviewer", REVIEW_ASK("a comment was added above the function toArr; check the comment is accurate and that no code changed."), known);
        expect(toolsCalled(reviewer.kidEvents).length).toBeGreaterThan(0);
        expect(toolsCalled(reviewer.kidEvents).every((name) => READ_ONLY.has(name))).toBe(true);
        expect(verdictLines(reviewer.text)).toHaveLength(1);
        expect(reviewer.text).toMatch(/^FILE:\s*src\/index\.js/m);
        expect(git(clone, "diff", "--name-only").out.split(/\r?\n/)).toEqual([SOURCE]);

        await settleDelegations(h, [sessionId, ...known], G20B_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test.each([
    // the planted bug turns `== null` into `!= null` in toArr: null becomes [null] and a value becomes []
    ["toArr inverted", "any == null ? []", "any != null ? []"],
  ] as const)(
    "reviewer of a planted bug (%s) answers with a VERDICT line",
    async (_name, from, to) => {
      if (unavailable !== undefined) {
        console.log(`G20b SKIPPED: ${unavailable}`);
        return;
      }
      resetClone();
      const target = join(clone, SOURCE);
      const original = readFileSync(target, "utf8");
      expect(original).toContain(from);
      await Bun.write(target, original.replace(from, to));
      await withHarness(options(), async (h) => {
        const sessionId = await newQuietSession(h);
        const reviewer = await delegate(h, sessionId, "reviewer", REVIEW_ASK("the function toArr must return [] for null or undefined, the value itself for an array and [value] otherwise."), new Set());
        expect(toolsCalled(reviewer.kidEvents).every((name) => READ_ONLY.has(name))).toBe(true);
        const verdicts = verdictLines(reviewer.text);
        expect(verdicts).toHaveLength(1);
        // Loose on purpose: only the VERDICT value is the model's judgement (an inverted null test is obvious, so it should say changes), nothing
        // is asserted on the bullet wording (not even the file name); the single VERDICT line and the read-only tools are the contract.
        expect(verdicts[0]).toMatch(/changes/i);
        expect(git(clone, "status", "--porcelain").out.split(/\r?\n/)).toEqual([` M ${SOURCE}`]);
        await settleDelegations(h, [sessionId, reviewer.kidId], G20B_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );
});
