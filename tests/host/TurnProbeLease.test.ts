import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { FolderScope } from "@agent-harness/core/SessionFolders";
import { createHost } from "@agent-harness/host";
import { workspaceProbe } from "@agent-harness/host/WorkspaceProbe";
import type { IHost } from "@agent-harness/host";
import { workspaceOfTurn } from "@agent-harness/sessions/Separators";
import { NestedLeaseError } from "@agent-harness/storage/orm/mikro/Unit";
import { FILES } from "../support/FileTools";
import { quietChat } from "./QuietChat";


const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];
const WELL_UNDER_LEASE_MS = 8_000;

function git(cwd: string, ...args: string[]): void {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

async function open(): Promise<{ host: IHost; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "turn-probe-"));
  dirs.push(dir);
  const reply = { text: "Done.", usage: { input: 10, output: 5 } };
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [reply, reply] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [...FILES] } },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, dir };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

async function snapshotOf(host: IHost, turnId: string): Promise<Record<string, unknown>> {
  return await host.withEnv(async (env) => (await env.uow.turns.get(turnId))!.snapshot as Record<string, unknown>);
}

describe("a turn start on one connection", () => {
  test.each(["turn.execute", "turns.claim"])("%s releases the connection before inspecting HEAD", async (label) => {
    const { host } = await open();
    const { session } = await host.createSession({ caller: ann });
    const probe = workspaceProbe(
      async (id, unit) => {
        await unit!.sessions.get(id);
        return ["repo"];
      },
      async () => {
        const current = await host.withEnv((env) => env.uow.sessions.get(session.id), {}, "host.stream");
        return current ? { branch: "main" } : null;
      },
    );
    const folders = await host.withEnv(async (env) => await probe.folders(session.id, env.uow), {}, label);
    expect(folders).toEqual([{ path: "repo", branch: "main" }]);
  }, 30_000);

  test("ends well under the lease timeout and writes snapshot.workspace", async () => {
    const { host } = await open();
    const { session } = await host.createSession({ caller: ann });
    const started = performance.now();
    const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "hello" });
    expect(performance.now() - started).toBeLessThan(WELL_UNDER_LEASE_MS);
    expect(workspaceOfTurn((await host.withEnv((env) => env.uow.turns.get(turn.id)))!)).toEqual([]);
  }, 30_000);

  test("tells folder_added when the session reaches a git folder", async () => {
    const { host, dir } = await open();
    const repo = join(dir, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "a.txt"), "a");
    git(repo, "init", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "first");
    const { session } = await host.createSession({ caller: ann });
    await host.generate({ caller: ann, sessionId: session.id, message: "one" });
    await host.addSessionFolder({ caller: ann, sessionId: session.id, scope: FolderScope.Chat, path: repo, access: "ask" });
    const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "two" });
    const snapshot = await snapshotOf(host, turn.id);
    expect(snapshot["workspace"]).toEqual([{ path: expect.stringContaining("repo"), branch: "main" }]);
    expect(snapshot["separators"]).toEqual([expect.objectContaining({ kind: "folder_added", branch: "main" })]);
  }, 30_000);
});

describe("a withEnv inside a withEnv that holds the lease", () => {
  test.each([
    { outer: undefined, inner: undefined, holder: "host.withEnv", waiter: "host.withEnv" },
    { outer: "turn.execute", inner: "probe", holder: "turn.execute", waiter: "probe" },
  ])("fails fast naming holder and waiter: $outer / $inner", async ({ outer, inner, holder, waiter }) => {
    const { host } = await open();
    const started = performance.now();
    const failure = await host
      .withEnv(async (env) => {
        await env.uow.sessions.get("none");
        await host.withEnv(async () => "never", {}, inner);
      }, {}, outer)
      .then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(NestedLeaseError);
    expect(failure).toMatchObject({ holder, waiter });
    expect(performance.now() - started).toBeLessThan(WELL_UNDER_LEASE_MS);
  }, 30_000);

  test("waits as before while the outer unit has taken no lease", async () => {
    const { host } = await open();
    expect(await host.withEnv(async () => await host.withEnv(async () => "inner"))).toBe("inner");
  }, 30_000);
});
