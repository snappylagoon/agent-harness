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
export const MRI_COMMIT = "62b9ce4f25e1f7b476c99858c20882d86c010085";
const SOURCE = "src/index.js";
const TURN_MS = 180_000;
const PROGRESS_MS = 20_000;
const READ_ONLY = new Set(["file_read"]);
const WRITES = new Set(["file_write"]);
const MAX_ADDED_LINES = 8;

const EXPLORER =
  "version: 1\nagent: explorer\ndescription: Finds where something is implemented in the working folder (read-only)\ninstructions: You only read. Look with file_read op list (for a folder, including .) and file_read op read (only for a file, never for a folder), never change anything. Reply with at most 4 lines, giving the relative path of the file and the function, variable or line numbers that implement what you were asked.\ntools: { enabled: [file_read] }\n";
const BUILDER =
  "version: 1\nagent: builder\ndescription: Makes one small, bounded change to a file of the working folder\ninstructions: Read the file (file_read op read), make exactly the change you are asked for with file_write op edit (one call), change nothing else, then reply done with the file name.\ntools: { enabled: [file_read, file_write] }\n";
const REVIEWER =
  "version: 1\nagent: reviewer\ndescription: Reviews a file of the working folder (read-only)\ninstructions: You only read. Read the file you are asked about with file_read op read. Your reply has exactly this shape and nothing else. First line is VERDICT with either approve or changes after the colon. Second line is the word FILE, a colon and the relative path of the file you reviewed. Then at most 3 lines starting with a dash.\ntools: { enabled: [file_read] }\n";

const LEAD_INSTRUCTIONS =
  "You are a lead. You never read, search or write files yourself: you hand each task to a sub-agent with agent_start (agents explorer, builder, reviewer), start exactly the one asked for with a full brief, never ask the user a question (the task is complete as given: pick the sensible reading and go), then end your turn: a delegation runs in the background and its result arrives later.";
const LEAD = `version: 1\nagent: lead\ndescription: Hands each task to a sub-agent\ninstructions: ${JSON.stringify(LEAD_INSTRUCTIONS)}\ntools: { enabled: [] }\ndelegates: [explorer, builder, reviewer]\n`;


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

function resetClone(): void {
  git(clone, "reset", "--hard", "--quiet", MRI_COMMIT);
  git(clone, "clean", "-fdq");
}

const options = (): HarnessOptions => ({
  id: "G20b",
  agents: { lead: LEAD, explorer: EXPLORER, builder: BUILDER, reviewer: REVIEWER },
  boxRoot: clone,
  builtinTools: ["file_read", "file_write"],
});

async function newQuietSession(h: Harness): Promise<string> {
  const operations = Object.fromEntries(ASPECT_IDS.map((id) => [id, { enabled: false }]));
  await h.host.updateSessionTypeSettings({ caller: h.caller, code: "chat", config: { operations } as never });
  return (await h.host.createSession({ caller: h.caller, agent: "lead" })).session.id;
}


type Call = { name?: string; input?: unknown; result?: unknown };
const callOf = (event: TraceEvent): Call | undefined => event.e["call"] as Call | undefined;

const toolsCalled = (events: readonly TraceEvent[]): string[] =>
  events.filter((event) => kindOf(event) === AiAgentEventKind.ToolResult).map((event) => callOf(event)?.name ?? "");

function finalText(events: readonly TraceEvent[]): string {
  const generated = events.filter((event) => kindOf(event) === AiAgentEventKind.ModelGenerated).at(-1);
  const content = ((generated?.e["generation"] as { message?: { content?: { kind?: string; text?: string }[] } } | undefined)?.message?.content ?? []) as { kind?: string; text?: string }[];
  return content.filter((part) => part.kind === "text").map((part) => part.text ?? "").join("\n");
}

type Delegated = { readonly kidId: string; readonly kidEvents: readonly TraceEvent[]; readonly text: string };

async function delegate(h: Harness, sessionId: string, profile: string, message: string, known: Set<string>): Promise<Delegated> {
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
    state = "waiting for the child turn to end";
    const kidEvents = await waitFor(`G20b ${profile} child turn`, async () => {
      const events = await h.events(kid.id);
      return events.some((event) => kindOf(event) === AiAgentEventKind.TurnEnded) ? events : undefined;
    }, TURN_MS, 1_000);
    expect((kidEvents.find((event) => kindOf(event) === SessionEventKind.SessionCreated)?.e ?? {})).toMatchObject({ parentSessionId: sessionId, parentTurnId: turnId });
    await waitDelegationsSettled(h, sessionId, known.size, `G20b ${profile}`, TURN_MS, (text) => {
      state = text;
    });
    console.log(`G20b ${profile} child ended, lead idle after ${Math.round((Date.now() - started) / 1000)}s`);
    return { kidId: kid.id, kidEvents, text: finalText(kidEvents) };
  } finally {
    clearInterval(tick);
  }
}

const verdictLines = (text: string): string[] => text.split("\n").filter((line) => /VERDICT:\s*(approve|changes)/i.test(line));

const REVIEW_ASK = (what: string): string =>
  `Use agent_start with the agent reviewer to review ${SOURCE}: ${what} Tell the reviewer to reply in its fixed shape: a first line VERDICT: approve or VERDICT: changes, a second line FILE: and the path, then at most 3 dash lines. Report its verdict.`;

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

        const explorer = await delegate(h, sessionId, "explorer", "Use agent_start with the agent explorer to find where the parser handles negated flags such as --no-flag (and boolean flags). Report the file and the code it named.", known);
        const explored = toolsCalled(explorer.kidEvents);
        expect(explored.length).toBeGreaterThan(0);
        expect(explored.every((name) => READ_ONLY.has(name))).toBe(true);
        expect(git(clone, "status", "--porcelain").out).toBe("");
        const named = [...explorer.text.matchAll(/[\w./-]+\.(?:js|ts|md|json)\b/g)].map((m) => m[0]).filter((path) => existsSync(join(clone, path)));
        expect(named).toContain(SOURCE);
        const source = readFileSync(join(clone, SOURCE), "utf8");
        const symbols = ["no-", "toVal", "opts.boolean", "out[name] = false"].filter((symbol) => explorer.text.includes(symbol) && source.includes(symbol));
        expect(symbols.length).toBeGreaterThan(0);

        const builder = await delegate(h, sessionId, "builder", `Use agent_start with the agent builder to add a short comment (one to three lines starting with //) above the function toArr in ${SOURCE}, saying what it does. Nothing else may change.`, known);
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
        expect(verdicts[0]).toMatch(/changes/i);
        expect(git(clone, "status", "--porcelain").out.split(/\r?\n/)).toEqual([` M ${SOURCE}`]);
        await settleDelegations(h, [sessionId, reviewer.kidId], G20B_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );
});
