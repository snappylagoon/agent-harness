import { goldenLabel } from "../support/Titles";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { NoteName } from "@agent-harness/host/NoteName";

import { PROCESS_PREFIX } from "../../../scripts/Golden";
import { askAndWait, live, openLiveHost, tempFolder, toolCalls } from "../files/Live";
import type { LiveHost } from "../files/Live";
import { assertJournal } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { git, makeRepo } from "../projects/Repos";

// G61: the environment and git notes on a real model. A session on a project of one real repo, on a branch only the git note names,
// with the default settings: the model names the branch and the shell from the notes alone, with no tool call.

export const manifest = defineManifest({ id: "G61", tier: "live", cost: "cents", lane: "parallel", events: [{ kind: AiAgentEventKind.TurnEnded, min: 1 }] });
export const manifests = [manifest] as const;

const FINAL_ANSWER = "final_answer";
const TEST_TIMEOUT_MS = 240_000;

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${PROCESS_PREFIX}${prefix}-`)));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

/** The text of every note of the given name stored in the session's messages, by turn. */
async function notesNamed(world: LiveHost, sessionId: string, name: string): Promise<string[][]> {
  const { host, caller } = world;
  const open = `<note name="${name}">`;
  const perTurn: string[][] = [];
  for (const turn of (await host.listTurns({ caller, sessionId })).items) {
    const { messages } = await host.getTurn({ caller, sessionId, turnId: turn.id });
    const found: string[] = [];
    for (const row of messages) {
      for (const part of row.message.content) {
        if (part.kind === "text" && part.text.startsWith(open)) found.push(part.text);
      }
    }
    perTurn.push(found);
  }
  return perTurn;
}

describe.skipIf(!live)(goldenLabel("G61"), () => {
  let world: LiveHost | null = null;

  afterEach(async () => {
    await world?.dispose();
    world = null;
  });

  test("the model names the branch and the shell from the notes alone, and the second turn does not repeat them", async () => {
    const root = tempDir("g61");
    const branch = `notes-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const repo = makeRepo(root, { name: "app", files: { "readme.txt": "notes" } });
    git(repo, "checkout", "-b", branch);
    world = await openLiveHost({ projects: tempFolder(root, "projects") });
    const live = world;
    const { host, caller } = live;
    const made = await host.createProject({ caller, name: `notes ${branch}`, repos: [repo] });
    const sessionId = (await host.createSession({ caller, project: made.project.slug })).session.id;

    const first = await askAndWait(live, sessionId, "From the notes at the start of this conversation alone, without running any tool, tell me the git branch and the shell. Answer with the branch name and the shell name.");

    const [environment] = await notesNamed(live, sessionId, NoteName.Environment);
    const [gitNotes] = await notesNamed(live, sessionId, NoteName.Git);
    expect(environment).toHaveLength(1);
    expect(gitNotes).toHaveLength(1);
    expect(gitNotes![0]).toContain(branch);
    const shellLine = environment![0]!.split("\n").find((line) => line.trim().startsWith("shell:"));
    expect(shellLine).toBeDefined();
    const shell = basename(shellLine!.split(":").slice(1).join(":").trim().replaceAll("\\", "/")).replace(/\.exe$/i, "");
    expect(shell).not.toBe("");

    expect(await toolCalls(live, sessionId)).toEqual([]);
    expect(first.state).toBe(FINAL_ANSWER);
    expect(first.answer).toContain(branch);
    expect(first.answer.toLowerCase()).toContain(shell.toLowerCase());

    // a second turn: nothing changed, so neither note is written again
    const second = await askAndWait(live, sessionId, "Say done.");
    expect(second.state).toBe(FINAL_ANSWER);
    for (const name of [NoteName.Environment, NoteName.Git]) {
      expect((await notesNamed(live, sessionId, name)).map((found) => found.length)).toEqual([1, 0]);
    }

    await assertJournal({ host, caller, sessionIds: [sessionId], manifest, allow: [] });
  }, TEST_TIMEOUT_MS);
});
