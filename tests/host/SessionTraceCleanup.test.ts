import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { deferred, withTimeout } from "@agent-harness/core/Async";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { TerminalOpener } from "@agent-harness/core/Terminals";
import { LocalFileStore, MemoryFileStore, S3FileStore } from "@agent-harness/sessions/FileStores";
import type { IFileStore } from "@agent-harness/sessions/FileStores";
import { AiErrorCode, AiRole } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { dataOf, scopedTenant } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";
import type { IHost } from "@agent-harness/host";
import { collectSessionTraces, runPostCommitSessionCleanup, postCommitSessionCleanupStatus } from "@agent-harness/host/SessionTraceCleanup";
import { awaitSessionCleanupShutdown, beginSessionCleanupShutdown, SessionCleanupShutdownPending, withSessionDeletionAdmission } from "@agent-harness/host/SessionDeletionCleanup";
import { spillFolderOf } from "@agent-harness/agent";
import { generate as generateSession } from "@agent-harness/sessions/services/SessionGeneration";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { attachFile, withSessionCleanupActivity } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { createSession, deleteSession } from "@agent-harness/sessions/services/Sessions";
import { sessionIdRetired } from "@agent-harness/sessions/services/SessionDeletionIdentity";
import { collectFileBlobs, collectOwnedFileBlobs, releaseFileBlobs } from "@agent-harness/sessions/services/SessionFileBlobs";
import { BLOB_OWNERSHIP_KEY, blobOwnershipId, putOwnedBlob, registerBlobWriter, settleBlobWriterFailure } from "@agent-harness/sessions/services/BlobOwnership";
import { recordSessionTraceCleanup, sessionTraceCleanupNamespace, sessionTraceCleanupTicket } from "@agent-harness/sessions/services/SessionTraceCleanup";
import { seedSession } from "../db/support";
import { LocalTraceStore, sessionPrefix } from "@agent-harness/sessions/Trace";

const ann = AiCallerSchema.parse({ id: "ann" });
const hosts: IHost[] = [];
const dirs: string[] = [];
const data = new TextEncoder().encode("trace\n");
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "host-trace-cleanup-"));
  dirs.push(dir);
  return dir;
}
async function open(dir: string, traceDir = join(dir, "traces"), options: { traceEnabled?: boolean; toolOutputDir?: string; snapshotsDir?: string; harnessSessionsDir?: string; files?: IFileStore; withData?: boolean } = {}): Promise<IHost> {
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll(String.fromCharCode(92), "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello", "hello", "hello", "hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ...(options.withData === true ? [{ id: "data", module: "@agent-harness/plugin-data/Data", options: { gcIntervalSeconds: 0 } }] : []),
    ] as never,
    agent: { model: "fake:scripted" }, access: new OwnerOnly(),
    trace: options.traceEnabled === false ? undefined : { directory: traceDir }, toolOutputDir: options.toolOutputDir, snapshotsDir: options.snapshotsDir, harnessSessionsDir: options.harnessSessionsDir, files: options.files, embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false },
  });
  hosts.push(host);
  return host;
}
async function stop(host: IHost) {
  hosts.splice(hosts.indexOf(host), 1);
  await host.dispose();
}
const create = async (host: IHost, input: Partial<Parameters<IHost["createSession"]>[0]> = {}) =>
  (await host.createSession({ caller: ann, tenant: "acme", ...input })).session;
const ticket = (host: IHost, id: string) => host.withEnv(env => sessionTraceCleanupTicket(env, id));
const write = (store: LocalTraceStore, id: string) => store.put(`${sessionPrefix(id)}turn/1/api-events.jsonl`, data);
// Synthetic pre-verified tickets exercise maintenance without promoting production observations.
async function seedMaintenanceTicket(host: IHost, id: string) {
  await host.withEnv(async env => {
    await env.uow.pluginData.create({ tenant: "default", plugin: "session-trace-cleanup", collection: "deletions", scopeKind: "global", scopeId: "" }, id, {
      phase: "pending", ownership: "trace_creation", prefix: sessionPrefix(id), storeScope: env.trace!.store.cleanupScope, attempts: 0, nextAttemptAt: 0,
    });
  });
}
async function traced(host: IHost) {
  const session = await create(host);
  const result = await host.generate({ caller: ann, sessionId: session.id, message: "hello" });
  return { session, turn: result.turn };
}
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("deletion and restart retain JSONL while automatic cleanup is disabled", async () => {
  const dir = await folder();
  const first = await open(dir);
  const { session } = await traced(first);
  const store = new LocalTraceStore(join(dir, "traces"));
  await first.deleteSession({ caller: ann, sessionId: session.id });
  expect((await ticket(first, session.id))?.data).toMatchObject({ phase: "retained", attempts: 0 });
  await stop(first);
  const second = await open(dir);
  await second.start();
  expect((await store.list(sessionPrefix(session.id))).length).toBeGreaterThan(0);
  expect((await ticket(second, session.id))?.data["attempts"]).toBe(0);
  expect((await collectSessionTraces(second)).examined).toBe(0);
}, 60_000);

test("rollback retains rows and JSONL without a committed ticket", async () => {
  const dir = await folder();
  const host = await open(dir);
  const { session } = await traced(host);
  const store = new LocalTraceStore(join(dir, "traces"));
  await expect(host.withEnv(async env => {
    await deleteSession(env, { caller: ann, sessionId: session.id });
    throw new Error("rollback deletion");
  })).rejects.toThrow("rollback deletion");
  expect(await host.withEnv(env => env.uow.sessions.get(session.id))).not.toBeNull();
  expect(await ticket(host, session.id)).toBeNull();
  expect((await store.list(sessionPrefix(session.id))).length).toBeGreaterThan(0);
}, 60_000);

test("a real SessionBranching fork and its started descendants survive source-tree deletion", async () => {
  const dir = await folder();
  const host = await open(dir);
  const { session: root, turn } = await traced(host);
  const transcript = await host.getTranscript({ caller: ann, sessionId: root.id });
  const message = transcript.items[0]!.messages.filter(row => row.message.role === AiRole.ASSISTANT).at(-1)!;
  const fork = (await host.branchFromMessage({ caller: ann, sessionId: root.id, messageId: message.id })).session;
  const child = await create(host, { parentSessionId: root.id, parentCallId: "call-child" });
  const nested = await create(host, { parentSessionId: child.id, parentCallId: "call-nested" });
  const forkChild = await create(host, { parentSessionId: fork.id, parentCallId: "call-fork" });
  const store = new LocalTraceStore(join(dir, "traces"));
  for (const row of [child, nested, fork, forkChild]) await write(store, row.id);
  await store.put(`provenance/${turn.id}.jsonl`, data);
  const output = await host.deleteSession({ caller: ann, sessionId: root.id });
  expect([...output.deletedSessionIds].sort()).toEqual([root.id, child.id, nested.id].sort());
  expect(output.forksDetached).toBe(1);
  for (const row of [fork, forkChild]) expect(await host.withEnv(env => env.uow.sessions.get(row.id))).not.toBeNull();
  expect(await store.get(`provenance/${turn.id}.jsonl`)).toEqual(data);
  expect(await ticket(host, fork.id)).toBeNull();
}, 60_000);

test("case-equivalent new session IDs have one namespace", async () => {
  const host = await open(await folder());
  const original = await create(host, { sessionId: "CaseSession88" });
  await host.generate({ caller: ann, sessionId: original.id, message: "trace the original" });
  await expect(create(host, { sessionId: "casesession88" })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
}, 60_000);

test("a store switch before deletion cannot relabel the original trace store", async () => {
  const dir = await folder();
  const first = await open(dir);
  const { session } = await traced(first);
  const original = new LocalTraceStore(join(dir, "traces"));
  await stop(first);
  const changedDir = join(dir, "different-traces");
  const changed = new LocalTraceStore(changedDir);
  await write(changed, session.id);
  const second = await open(dir, changedDir);
  await second.deleteSession({ caller: ann, sessionId: session.id });
  expect((await second.withEnv(env => sessionTraceCleanupNamespace(env, session.id)))?.data["stores"]).toEqual([original.cleanupScope]);
  expect((await ticket(second, session.id))?.data).toMatchObject({ phase: "retained", storeScope: null });
  await collectSessionTraces(second);
  expect((await original.list(sessionPrefix(session.id))).length).toBeGreaterThan(0);
  expect(await changed.list(sessionPrefix(session.id))).toHaveLength(1);
}, 60_000);

test("terminal cleanup failures do not skip descendants or report a committed delete as failed", async () => {
  const host = await open(await folder());
  const root = await create(host);
  const child = await create(host, { parentSessionId: root.id, parentCallId: "call-child" });
  const internals = host as unknown as { closeAgentTerminals(id: string): Promise<void>; toolOwners: Map<string, ReadonlyMap<string, string>> };
  internals.toolOwners.set(root.id, new Map());
  internals.toolOwners.set(child.id, new Map());
  const close = spyOn(internals, "closeAgentTerminals").mockRejectedValue(new Error("terminal unavailable"));
  try {
    expect((await host.deleteSession({ caller: ann, sessionId: root.id })).deleted).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
    expect(internals.toolOwners.size).toBe(0);
    expect(await ticket(host, child.id)).toBeNull();
  } finally { close.mockRestore(); }
}, 60_000);

test("a stale failure acknowledgement cannot overwrite a completed ticket", async () => {
  const host = await open(await folder());
  const { session } = await traced(host);
  await host.deleteSession({ caller: ann, sessionId: session.id });
  const stale = (await ticket(host, session.id))!;
  await host.withEnv(env => recordSessionTraceCleanup(env, stale, { phase: "purged" }));
  await host.withEnv(env => recordSessionTraceCleanup(env, stale, { phase: "pending", error: "late failure" }));
  expect((await ticket(host, session.id))?.data["phase"]).toBe("purged");
}, 60_000);

test("legacy case aliases are retained without assigning current-store ownership", async () => {
  const dir = await folder();
  const host = await open(dir);
  const store = new LocalTraceStore(join(dir, "traces"));
  const ids = ["LegacyAlias88", "legacyalias88"];
  await host.withEnv(async env => {
    for (const id of ids) await seedSession(env.uow, { id, ownerId: ann.id, tenant: "acme" });
  });
  for (const id of ids) await host.generate({ caller: ann, sessionId: id, message: "trace legacy alias" });
  expect((await host.withEnv(env => sessionTraceCleanupNamespace(env, ids[0]!)))?.data).toMatchObject({ origin: "legacy", phase: "ambiguous", owner: null });
  for (const id of ids) {
    await host.deleteSession({ caller: ann, sessionId: id });
    expect((await ticket(host, id))?.data).toMatchObject({ phase: "retained", storeScope: null, ownership: "ambiguous_legacy" });
    expect((await store.list(sessionPrefix(id))).length).toBeGreaterThan(0);
  }
}, 60_000);

test("retry acknowledgement failure is isolated and failures back off", async () => {
  const host = await open(await folder());
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const session = await create(host);
    await host.deleteSession({ caller: ann, sessionId: session.id });
    await seedMaintenanceTicket(host, session.id);
    ids.push(session.id);
  }
  let calls = 0;
  const port = {
    async withEnv<T>(work: (env: SessionEnv) => Promise<T>): Promise<T> {
      calls += 1;
      if (calls === 3) throw new Error("acknowledgement unavailable");
      return host.withEnv(work);
    },
  };
  const report = await collectSessionTraces(port);
  expect(report).toMatchObject({ examined: 2, ackFailed: 1, deferred: 2 });
  const attempts = await Promise.all(ids.map(async id => (await ticket(host, id))!.data["attempts"]));
  expect(attempts.sort()).toEqual([0, 1]);
  expect((await collectSessionTraces(host)).examined).toBe(1);
  expect((await collectSessionTraces(host)).examined).toBe(0);
}, 60_000);

test.each(["cancelled", "budget"] as const)("retry stops on %s without starting more database work", async reason => {
  const signal = new AbortController();
  const entered = deferred();
  const release = deferred<unknown>();
  let calls = 0;
  const port = {
    async withEnv<T>(): Promise<T> { calls += 1; entered.resolve(); return release.promise as Promise<T>; },
  };
  const collecting = collectSessionTraces(port, undefined, { signal: signal.signal, budgetMs: reason === "budget" ? 5 : 2000 });
  await entered.promise;
  if (reason === "cancelled") signal.abort(new Error("cancelled"));
  try {
    expect((await collecting).stopped).toBe(reason);
    expect((await collectSessionTraces(port, undefined, { budgetMs: 5 })).stopped).toBe("busy");
    expect(calls).toBe(1);
  }
  finally { release.resolve([]); }
});

async function subprocess(mode: string, dir: string, id: string) {
  const child = Bun.spawn([process.execPath, "--no-env-file", "tests/host/SessionTraceCleanupProcess.ts", mode, dir, id], { cwd: process.cwd(), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let output = "";
  const draining = (async () => {
    const reader = child.stdout.getReader();
    try { while (true) { const chunk = await reader.read(); if (chunk.done) return; output += new TextDecoder().decode(chunk.value); } }
    finally { reader.releaseLock(); }
  })();
  const errors = new Response(child.stderr).text();
  return {
    send(line: string) { child.stdin.write(line + String.fromCharCode(10)); },
    async heard(line: string) {
      const end = Date.now() + 10_000;
      while (!output.includes(line) && Date.now() < end) await Bun.sleep(5);
      if (!output.includes(line)) throw new Error(`STALE: trace cleanup fixture ${mode}: ${output}`);
    },
    async finished() { const code = await withTimeout(10, () => child.exited, () => new Error("STALE: trace cleanup subprocess exit")); await draining; if (code !== 0) throw new Error(await errors); return output; },
    async stop() { if (child.exitCode === null) child.kill(); await child.exited; await draining; await errors; },
  };
}

test("another process's timed-out writer forces local purge to remain deferred", async () => {
  const dir = await folder();
  const id = "process_session_88";
  const store = new LocalTraceStore(join(dir, "traces"));
  await write(store, id);
  const child = await subprocess("writer", dir, id);
  try {
    await child.heard("ready");
    await expect(import("@agent-harness/sessions/Trace").then(trace => trace.purgeTrace({ store }, sessionPrefix(id)))).rejects.toThrow("exclusive cross-host");
    child.send("release");
    await child.heard("settled");
    expect(await child.finished()).toContain("settled");
    expect((await store.list(sessionPrefix(id))).length).toBeGreaterThan(0);
  } finally { await child.stop(); }
}, 60_000);

test("two processes reuse the traced ID or report the specific case-alias conflict", async () => {
  const dir = await folder();
  const host = await open(dir);
  const original = await create(host, { sessionId: "ProcessAlias88" });
  await host.generate({ caller: ann, sessionId: original.id, message: "register a trace write" });
  const one = await subprocess("create", dir, "ProcessAlias88");
  const two = await subprocess("create", dir, "processalias88");
  try {
    const results = await Promise.all([one.finished(), two.finished()]);
    expect(results.filter(result => result.includes("existing"))).toHaveLength(1);
    expect(results.filter(result => result.includes(`refused:${AiErrorCode.VersionConflict}`))).toHaveLength(1);
    expect((await host.withEnv(env => env.uow.sessions.byIds(["ProcessAlias88", "processalias88"])))).toHaveLength(1);
  } finally { await one.stop(); await two.stop(); }
}, 60_000);

test("child admission in another process rechecks the parent after deletion commits", async () => {
  const dir = await folder();
  const host = await open(dir);
  const root = await create(host);
  const child = await subprocess("admit", dir, root.id);
  const entered = deferred();
  const release = deferred();
  let deleting: Promise<unknown> | undefined;
  try {
    await child.heard("ready");
    deleting = host.withEnv(async env => { await deleteSession(env, { caller: ann, sessionId: root.id }); entered.resolve(); await release.promise; });
    deleting.catch(entered.reject);
    await withTimeout(10, () => entered.promise);
    child.send("go");
    await child.heard("attempt");
    release.resolve();
    await deleting;
    expect(await child.finished()).toContain(`refused:${AiErrorCode.InvalidInput}`);
    expect(await host.withEnv(env => env.uow.sessions.childrenOf(root.id))).toHaveLength(0);
  } finally { release.resolve(); try { await deleting; } finally { await child.stop(); } }
}, 60_000);

test("one maintenance pass examines at most four due tickets", async () => {
  const host = await open(await folder());
  for (let i = 0; i < 5; i++) {
    const session = await create(host);
    await host.deleteSession({ caller: ann, sessionId: session.id });
    await seedMaintenanceTicket(host, session.id);
  }
  const examined = (await collectSessionTraces(host)).examined;
  expect(examined).toBeGreaterThan(0);
  expect(examined).toBeLessThanOrEqual(4);
}, 60_000);

test("deletion rejects a changed descendant set before removing any session", async () => {
  const host = await open(await folder());
  const root = await create(host);
  await expect(host.withEnv(async env => {
    const children = env.uow.sessions.childrenOf.bind(env.uow.sessions);
    const changed = spyOn(env.uow.sessions, "childrenOf").mockImplementationOnce(async id => {
      const snapshot = await children(id);
      await seedSession(env.uow, { ownerId: ann.id, tenant: "acme", parentSessionId: root.id, parentCallId: "late-child" });
      return snapshot;
    });
    try { await deleteSession(env, { caller: ann, sessionId: root.id }); }
    finally { changed.mockRestore(); }
  })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  expect(await host.withEnv(env => env.uow.sessions.get(root.id))).not.toBeNull();
  expect(await ticket(host, root.id)).toBeNull();
}, 60_000);

test.each(["root", "descendant"] as const)("locked deletion refuses activity in the %s before deleting rows", async target => {
  const host = await open(await folder());
  const root = await create(host);
  const child = await create(host, { parentSessionId: root.id, parentCallId: "busy-child" });
  await host.withEnv(env => startTurn(env, { caller: ann, sessionId: target === "root" ? root.id : child.id, message: "pending" }));
  await expect(host.deleteSession({ caller: ann, sessionId: root.id })).rejects.toMatchObject({ code: "turn_running" });
  expect(await host.withEnv(env => env.uow.sessions.byIds([root.id, child.id]))).toHaveLength(2);
  expect(await ticket(host, root.id)).toBeNull();
}, 60_000);

test.each([true, false])("creation and real branching never scan historical sessions or tickets (tracing %p)", async traceEnabled => {
  const host = await open(await folder(), undefined, { traceEnabled });
  const { session: source } = await traced(host);
  const transcript = await host.getTranscript({ caller: ann, sessionId: source.id });
  const answer = transcript.items[0]!.messages.filter(row => row.message.role === AiRole.ASSISTANT).at(-1)!;
  await host.withEnv(async env => {
    // Forbid history enumeration rather than building thousands of irrelevant rows.
    // This verifies creation cost is independent of the former 4096-row cutoff.
    const sessions = spyOn(env.uow.sessions, "list").mockRejectedValue(new Error("session history scan forbidden"));
    const tickets = spyOn(env.uow.pluginData, "list").mockRejectedValue(new Error("ticket history scan forbidden"));
    try {
      const created = await createSession(env, { caller: ann, agentRef: "agent", tenant: "acme" });
      const branch = await branchFromMessage(env, { caller: ann, sessionId: source.id, messageId: answer.id });
      expect(created.created).toBe(true);
      expect(branch.session.forkedFromSessionId).toBe(source.id);
      expect(sessions).not.toHaveBeenCalled();
      expect(tickets).not.toHaveBeenCalled();
    } finally { sessions.mockRestore(); tickets.mockRestore(); }
  });
}, 60_000);

test("deleting a session retains a spill folder shared with a punctuation alias", async () => {
  const dir = await folder();
  const output = join(dir, "tool-output");
  const host = await open(dir, undefined, { toolOutputDir: output });
  const deleted = await create(host, { sessionId: "abcdefgh" });
  const survivor = await create(host, { sessionId: "abcd-efgh" });
  expect(spillFolderOf(deleted.id)).toBe(spillFolderOf(survivor.id));
  const shared = join(output, spillFolderOf(survivor.id));
  await mkdir(shared, { recursive: true });
  await writeFile(join(shared, "bash-shared.txt"), data);
  await host.deleteSession({ caller: ann, sessionId: deleted.id });
  expect(await readFile(join(shared, "bash-shared.txt"))).toEqual(Buffer.from(data));
  expect(await host.withEnv(env => env.uow.sessions.get(survivor.id))).not.toBeNull();
}, 60_000);

test("tree deletion retains root and legacy descendant spills shared with a surviving case alias", async () => {
  const dir = await folder();
  const output = join(dir, "tool-output");
  const host = await open(dir, undefined, { toolOutputDir: output });
  const root = await create(host);
  const childIds = ["CaseSpill88", "casespill88"];
  const survivorId = "CASESPILL88";
  await host.withEnv(async env => {
    for (const id of childIds) await seedSession(env.uow, { id, ownerId: ann.id, tenant: "acme", parentSessionId: root.id, parentCallId: `legacy-${id}` });
    await seedSession(env.uow, { id: survivorId, ownerId: ann.id, tenant: "acme" });
  });
  const folders = [spillFolderOf(root.id), spillFolderOf(survivorId)] as const;
  for (const id of childIds) expect(spillFolderOf(id)).toBe(folders[1]);
  for (const name of folders) {
    await mkdir(join(output, name), { recursive: true });
    await writeFile(join(output, name, "bash-kept.txt"), data);
  }
  const result = await host.deleteSession({ caller: ann, sessionId: root.id });
  expect([...result.deletedSessionIds].sort()).toEqual([root.id, ...childIds].sort());
  for (const name of folders) expect(await readFile(join(output, name, "bash-kept.txt"))).toEqual(Buffer.from(data));
  expect(await host.withEnv(env => env.uow.sessions.get(survivorId))).not.toBeNull();
}, 60_000);

test.each(["root", "descendant"] as const)("deleting a legacy %s retains case-equivalent snapshot folders", async placement => {
  const dir = await folder();
  const snapshotsDir = join(dir, "snapshots");
  const host = await open(dir, undefined, { snapshotsDir });
  const ids = ["LegacySnapshot88", "legacysnapshot88"];
  const root = placement === "descendant" ? await create(host) : null;
  await host.withEnv(async env => {
    await seedSession(env.uow, { id: ids[0]!, ownerId: ann.id, tenant: "acme", parentSessionId: root?.id ?? null, parentCallId: root === null ? null : "snapshot-child" });
    await seedSession(env.uow, { id: ids[1]!, ownerId: ann.id, tenant: "acme" });
  });
  for (const id of ids) {
    await mkdir(join(snapshotsDir, `${id}.git`), { recursive: true });
    await writeFile(join(snapshotsDir, `${id}.git`, "keep"), data);
  }
  const snapshots = (host as unknown as { snapshots: { remove(id: string): Promise<void> } }).snapshots;
  const remove = spyOn(snapshots, "remove");
  try {
    await host.deleteSession({ caller: ann, sessionId: root?.id ?? ids[0]! });
    expect(remove).not.toHaveBeenCalled();
    for (const id of ids) expect(await readFile(join(snapshotsDir, `${id}.git`, "keep"))).toEqual(Buffer.from(data));
  } finally { remove.mockRestore(); }
}, 60_000);

test.each(["unconfigured", "disabled_writer", "unused_enabled"] as const)("never-written sessions and real branches allocate no trace cleanup records: %s", async mode => {
  const dir = await folder();
  const host = await open(dir, undefined, { traceEnabled: mode !== "unconfigured" });
  const source = await create(host);
  if (mode === "disabled_writer") {
    await host.withEnv(async env => await generateSession(env, { caller: ann, sessionId: source.id, message: "untraced" }), { trace: { store: new LocalTraceStore(join(dir, "traces")), write: false } });
  } else await host.generate({ caller: ann, sessionId: source.id, message: "source" });
  const transcript = await host.getTranscript({ caller: ann, sessionId: source.id });
  const answer = transcript.items[0]!.messages.filter(row => row.message.role === AiRole.ASSISTANT).at(-1)!;
  const branch = (await host.branchFromMessage({ caller: ann, sessionId: source.id, messageId: answer.id })).session;
  const unused = await create(host);
  const untraced = [branch.id, unused.id, ...(mode === "unused_enabled" ? [] : [source.id])];
  for (const id of untraced) {
    expect(await host.withEnv(env => sessionTraceCleanupNamespace(env, id))).toBeNull();
    await host.deleteSession({ caller: ann, sessionId: id });
    expect(await ticket(host, id)).toBeNull();
    expect(await host.withEnv(env => sessionTraceCleanupNamespace(env, id))).toBeNull();
  }
}, 60_000);

test.each([4095, 4096, 4097])("creation is independent of %i legacy session rows", async count => {
  const host = await open(await folder(), undefined, { traceEnabled: false });
  const exemplar = await create(host);
  const rows = Array.from({ length: count }, (_unused, i) => ({ ...exemplar, id: `legacy-${String(count - i).padStart(6, "0")}`, updatedAt: new Date("2030-01-01T00:00:00Z") }));
  await host.withEnv(async env => {
    const scan = spyOn(env.uow.sessions, "list").mockImplementation(async query => rows.filter(row => query.before === null || query.before === undefined || row.id < query.before[1]).slice(0, query.limit));
    try {
      expect((await createSession(env, { caller: ann, agentRef: "agent", tenant: "acme" })).created).toBe(true);
      expect(scan).not.toHaveBeenCalled();
    } finally { scan.mockRestore(); }
  });
}, 60_000);

test("postcommit timeout retains the shared gate and starts no queued database cleanup", async () => {
  const entered = deferred();
  const release = deferred();
  let databaseCalls = 0;
  const host = { async withEnv<T>(): Promise<T> { databaseCalls += 1; return [] as unknown as T; } };
  const effects = [
    { action: "blocked_terminal", sessionId: "s", work: () => { entered.resolve(); return release.promise; } },
    { action: "database_cleanup", sessionId: "s", work: () => host.withEnv() },
  ];
  const first = runPostCommitSessionCleanup(host, effects, { budgetMs: 5 });
  await entered.promise;
  try {
    expect(await first).toMatchObject({ attempted: 1, skipped: 1, stopped: "budget" });
    expect(await runPostCommitSessionCleanup(host, effects)).toMatchObject({ attempted: 0, stopped: "busy" });
    expect((await collectSessionTraces(host)).stopped).toBe("busy");
    expect(databaseCalls).toBe(0);
  } finally { release.resolve(); await release.promise; }
  await cleanupSettled(host);
  expect(databaseCalls).toBe(1);
});

test("postcommit cleanup retains effects beyond the pass cap and drains them", async () => {
  const host = {};
  let called = 0;
  const effects = Array.from({ length: 65 }, (_unused, i) => ({ action: "effect", sessionId: String(i), work: () => { called += 1; } }));
  expect(await runPostCommitSessionCleanup(host, effects)).toMatchObject({ attempted: 64, skipped: 1, queued: 1, stopped: null });
  await cleanupSettled(host);
  expect(called).toBe(65);
});

async function cleanupSettled(host: object) {
  const deadline = Date.now() + 5000;
  while (postCommitSessionCleanupStatus(host).queued > 0 && Date.now() < deadline) await Bun.sleep(1);
  expect(postCommitSessionCleanupStatus(host).queued).toBe(0);
}

test("deleting a legacy native-state alias preserves both folders and the surviving session", async () => {
  const dir = await folder();
  const native = join(dir, "native");
  const host = await open(dir, undefined, { harnessSessionsDir: native });
  const ids = ["LegacyNative88", "legacynative88"];
  await host.withEnv(async env => { for (const id of ids) await seedSession(env.uow, { id, ownerId: ann.id, tenant: "acme" }); });
  for (const id of ids) {
    await mkdir(join(native, id), { recursive: true });
    await writeFile(join(native, id, "state.json"), data);
  }
  await host.deleteSession({ caller: ann, sessionId: ids[0]! });
  for (const id of ids) expect(await readFile(join(native, id, "state.json"))).toEqual(Buffer.from(data));
  expect(await host.withEnv(env => env.uow.sessions.get(ids[1]!))).not.toBeNull();
}, 60_000);

test("concurrent committed deletions retain the second session's runtime cleanup while busy", async () => {
  const host = await open(await folder());
  const one = await create(host);
  const two = await create(host);
  const entered = deferred();
  const release = deferred();
  const internals = host as unknown as { closeAgentTerminals(id: string): Promise<void>; toolOwners: Map<string, ReadonlyMap<string, string>> };
  internals.toolOwners.set(one.id, new Map());
  internals.toolOwners.set(two.id, new Map());
  const close = spyOn(internals, "closeAgentTerminals").mockImplementation(async id => { if (id === one.id) { entered.resolve(); await release.promise; } });
  const first = host.deleteSession({ caller: ann, sessionId: one.id });
  try {
    await withTimeout(5, () => entered.promise);
    expect((await host.deleteSession({ caller: ann, sessionId: two.id })).deleted).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(postCommitSessionCleanupStatus(host).queued).toBeGreaterThan(0);
    release.resolve();
    expect((await first).deleted).toBe(true);
    await cleanupSettled(host);
    expect(close).toHaveBeenCalledWith(two.id);
    expect(internals.toolOwners.size).toBe(0);
  } finally { release.resolve(); await first; close.mockRestore(); }
}, 60_000);

test("a deleted tree with more than 64 runtime effects eventually releases every session", async () => {
  const host = await open(await folder());
  const root = await create(host);
  const ids = [root.id];
  for (let i = 0; i < 20; i++) ids.push((await create(host, { parentSessionId: root.id, parentCallId: `child-${i}` })).id);
  const internals = host as unknown as { closeAgentTerminals(id: string): Promise<void>; toolOwners: Map<string, ReadonlyMap<string, string>> };
  for (const id of ids) internals.toolOwners.set(id, new Map());
  const close = spyOn(internals, "closeAgentTerminals").mockResolvedValue(undefined);
  try {
    expect((await host.deleteSession({ caller: ann, sessionId: root.id })).deletedSessionIds).toHaveLength(21);
    await cleanupSettled(host);
    expect(close).toHaveBeenCalledTimes(21);
    expect(internals.toolOwners.size).toBe(0);
  } finally { close.mockRestore(); }
}, 60_000);

test("terminal cleanup retains its gate until every closure settles and preserves all failures", async () => {
  const host = await open(await folder());
  const slow = deferred();
  const entered = deferred();
  const lifetime = new AbortController();
  const fastError = new Error("fast close failed");
  const slowError = new Error("slow close failed");
  const internals = host as unknown as { terminalsState: unknown; closeAgentTerminals(id: string): Promise<void> };
  const original = internals.terminalsState;
  internals.terminalsState = { registry: {
    list: () => ["fast", "slow"].map(id => ({ id, opener: TerminalOpener.Agent, ownerSessionId: "owned" })),
    close: async (id: string) => { if (id === "fast") throw fastError; entered.resolve(); await slow.promise; },
  } };
  try {
    const running = runPostCommitSessionCleanup(host, [{ action: "close", sessionId: "owned", work: () => internals.closeAgentTerminals("owned") }], { budgetMs: 5, lifetime: lifetime.signal });
    await withTimeout(1, () => entered.promise);
    expect((await running).stopped).toBe("budget");
    expect((await collectSessionTraces(host)).stopped).toBe("busy");
    expect(postCommitSessionCleanupStatus(host).failures).toHaveLength(0);
    slow.reject(slowError);
    lifetime.abort();
    const deadline = Date.now() + 1000;
    while (postCommitSessionCleanupStatus(host).failures.length === 0 && Date.now() < deadline) await Bun.sleep(1);
    const failure = postCommitSessionCleanupStatus(host).failures[0]?.error;
    if (!(failure instanceof AggregateError)) throw new Error("terminal failure aggregate was not retained");
    expect(failure.errors).toEqual([fastError, slowError]);
  } finally { slow.resolve(); lifetime.abort(); internals.terminalsState = original; }
}, 60_000);

test("a failed runtime effect remains retryable after its caller returns", async () => {
  const host = {};
  let attempts = 0;
  const lifetime = new AbortController();
  try {
    expect(await runPostCommitSessionCleanup(host, [{ action: "shutdown", sessionId: "s", work: async () => { attempts += 1; if (attempts === 1) throw new Error("temporary close failure"); } }], { lifetime: lifetime.signal })).toMatchObject({ failed: 1, queued: 1 });
    expect(postCommitSessionCleanupStatus(host).failures).toHaveLength(1);
    await cleanupSettled(host);
    expect(attempts).toBe(2);
  } finally { lifetime.abort(); }
});

test("blob cleanup intent survives busy work and a store switch without deleting either store", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const first = await open(dir, undefined, { files: store });
  const session = await create(first);
  const file = await first.attach({ caller: ann, sessionId: session.id, name: "blob.txt", mediaType: "text/plain", data });
  const entered = deferred();
  const release = deferred();
  const blocked = runPostCommitSessionCleanup(first, [{ action: "blocked", sessionId: "other", work: () => { entered.resolve(); return release.promise; } }], { budgetMs: 5 });
  try {
    await withTimeout(1, () => entered.promise);
    expect((await blocked).stopped).toBe("budget");
    await first.deleteSession({ caller: ann, sessionId: session.id });
    expect(await store.head("acme", file.storeKey)).not.toBeNull();
  } finally { release.resolve(); await blocked; }
  await cleanupSettled(first);
  await stop(first);
  const replacement = new LocalFileStore({ directory: join(dir, "replacement-blobs") });
  const sameHash = await replacement.put({ tenant: "acme", data });
  const second = await open(dir, undefined, { files: replacement });
  expect(await second.collectFiles()).toMatchObject({ released: 0 });
  expect(await store.head("acme", file.storeKey)).not.toBeNull();
  expect(await replacement.head("acme", sameHash.key)).not.toBeNull();
  const intent = await second.withEnv(env => env.uow.pluginData.get({ tenant: "default", plugin: "session-file-cleanup", collection: "blobs", scopeKind: "global", scopeId: "" }, JSON.stringify(["acme", file.sha256, file.storeKey])));
  expect(intent?.data).toMatchObject({ phase: "retained", ownership: "creation", attempts: 0 });
  expect(intent?.data["identity"]).toBe(await store.cleanupIdentity());
}, 60_000);

test("retired untraced IDs and descendants cannot be reused during delayed cleanup or after restart", async () => {
  const dir = await folder();
  const host = await open(dir, undefined, { traceEnabled: false });
  const root = await create(host, { sessionId: "RetiredRuntime88" });
  const child = await create(host, { sessionId: "RetiredChild88", parentSessionId: root.id, parentCallId: "started" });
  const entered = deferred();
  const release = deferred();
  const blocked = runPostCommitSessionCleanup(host, [{ action: "blocked", sessionId: "other", work: () => { entered.resolve(); return release.promise; } }], { budgetMs: 5 });
  try {
    await withTimeout(1, () => entered.promise);
    expect((await blocked).stopped).toBe("budget");
    await host.deleteSession({ caller: ann, sessionId: root.id });
    for (const id of [root.id, child.id, root.id.toLowerCase()]) await expect(create(host, { sessionId: id })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  } finally { release.resolve(); await blocked; }
  await cleanupSettled(host);
  await stop(host);
  const restarted = await open(dir, undefined, { traceEnabled: false });
  await expect(create(restarted, { sessionId: root.id })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
}, 60_000);

test("rolled-back deletion does not retire an untraced session ID", async () => {
  const host = await open(await folder(), undefined, { traceEnabled: false });
  const session = await create(host);
  await expect(host.withEnv(async env => {
    await deleteSession(env, { caller: ann, sessionId: session.id });
    throw new Error("rollback retirement");
  })).rejects.toThrow("rollback retirement");
  expect(await host.withEnv(env => sessionIdRetired(env, session.id))).toBe(false);
});

test("attachment awaiting row admission keeps its reused blob through deletion and collection", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const host = await open(dir, undefined, { files: store, traceEnabled: false });
  const owner = await create(host);
  const survivor = await create(host);
  const original = await host.attach({ caller: ann, sessionId: owner.id, name: "original.txt", mediaType: "text/plain", data });
  const put = store.put.bind(store);
  const entered = deferred();
  const release = deferred();
  const deleting = spyOn(store, "deleteOwned");
  const writing = spyOn(store, "put").mockImplementation(async input => {
    const result = await put(input);
    entered.resolve();
    await release.promise;
    return result;
  });
  const attached = host.attach({ caller: ann, sessionId: survivor.id, name: "reused.txt", mediaType: "text/plain", data });
  try {
    await withTimeout(1, () => entered.promise);
    await host.deleteSession({ caller: ann, sessionId: owner.id });
    expect(await host.collectFiles()).toMatchObject({ released: 0 });
    expect(await store.head("acme", original.storeKey)).not.toBeNull();
    expect(deleting).not.toHaveBeenCalled();
  } finally { release.resolve(); await attached; writing.mockRestore(); deleting.mockRestore(); }
  const published = await attached;
  expect(published.storeKey).toBe(original.storeKey);
  await host.deleteFile({ caller: ann, fileId: published.id });
  expect(await host.collectFiles()).toMatchObject({ released: 1 });
  expect(await store.head("acme", original.storeKey)).toBeNull();
}, 60_000);

for (const storeKey of ["acme/aa/aa/" + "a".repeat(64), "other/aa/aa/" + "a".repeat(64), "../ambiguous"]) {
  test(`legacy blob intent remains retained without trusting key or declared store identity: ${storeKey}`, async () => {
    const dir = await folder();
    const store = new LocalFileStore({ directory: join(dir, "blobs") });
    const host = await open(dir, undefined, { files: store, traceEnabled: false });
    const handle = { tenant: "acme", sha256: "a".repeat(64), storeKey };
    const key = { tenant: "default", plugin: "session-file-cleanup", collection: "blobs", scopeKind: "global", scopeId: "" } as const;
    const id = JSON.stringify([handle.tenant, handle.sha256, handle.storeKey]);
    await host.withEnv(env => env.uow.pluginData.create(key, id, { ...handle, phase: "pending", ownership: "verified", storeIdentity: "declared-at-deletion", nextAttemptAt: 0 }));
    const deleting = spyOn(store, "deleteOwned");
    try {
      expect(await host.collectFiles()).toMatchObject({ released: 0, rowsPurged: 0 });
      expect(await host.withEnv(env => releaseFileBlobs(env, [handle]))).toMatchObject({ released: 0, kept: 1 });
      expect(deleting).not.toHaveBeenCalled();
      expect((await host.withEnv(env => env.uow.pluginData.get(key, id)))?.data).toMatchObject({ phase: "retained", ownership: "unverified" });
    } finally { deleting.mockRestore(); }
  });
}

test("cleanup shutdown refuses dependency teardown until actual timed-out work settles", async () => {
  const host = { async withEnv<T>(): Promise<T> { throw new Error("must not open a unit during shutdown"); } };
  const entered = deferred();
  const release = deferred();
  const running = runPostCommitSessionCleanup(host, [{ action: "io", sessionId: "s", work: () => { entered.resolve(); return release.promise; } }], { budgetMs: 5 });
  await entered.promise;
  try {
    expect((await running).stopped).toBe("budget");
    await expect(awaitSessionCleanupShutdown(host, 5)).rejects.toMatchObject({ name: "SessionCleanupShutdownPending", pending: 1 });
    expect(await runPostCommitSessionCleanup(host, [{ action: "late", sessionId: "s", work: () => { throw new Error("must not run"); } }])).toMatchObject({ attempted: 0, stopped: "cancelled" });
    expect(await collectSessionTraces(host)).toMatchObject({ examined: 0, stopped: "cancelled" });
  } finally { release.resolve(); await running; }
  await awaitSessionCleanupShutdown(host, 1000);
});

test("shutdown waits for a deletion admitted before closing and refuses later admission", async () => {
  const host = {};
  const entered = deferred();
  const release = deferred();
  let effects = 0;
  const deleting = withSessionDeletionAdmission(host, async () => {
    entered.resolve();
    await release.promise;
    return await runPostCommitSessionCleanup(host, [{ action: "committed", sessionId: "s", work: () => { effects += 1; } }]);
  });
  await entered.promise;
  beginSessionCleanupShutdown(host);
  try {
    await expect(withSessionDeletionAdmission(host, async () => undefined)).rejects.toThrow("admission is closed");
    await expect(awaitSessionCleanupShutdown(host, 5)).rejects.toMatchObject({ pending: 1 });
  } finally { release.resolve(); await deleting; }
  await awaitSessionCleanupShutdown(host, 1000);
  expect(effects).toBe(0);
  expect(postCommitSessionCleanupStatus(host).queued).toBe(1);
});

test("host disposal leaves dependencies mounted while actual terminal cleanup is outstanding", async () => {
  const host = await open(await folder(), undefined, { traceEnabled: false });
  const entered = deferred();
  const release = deferred();
  const internals = host as unknown as { closeAllTerminals(): Promise<number> };
  const closing = spyOn(internals, "closeAllTerminals").mockResolvedValue(0);
  const cleanup = runPostCommitSessionCleanup(host, [{ action: "terminal", sessionId: "s", work: () => { entered.resolve(); return release.promise; } }], { budgetMs: 5 });
  try {
    await entered.promise;
    await cleanup;
    await expect(host.dispose()).rejects.toBeInstanceOf(SessionCleanupShutdownPending);
    expect(closing).not.toHaveBeenCalled();
    await expect(host.deleteSession({ caller: ann, sessionId: "closed-admission" })).rejects.toThrow("admission is closed");
    release.resolve();
    await stop(host);
    expect(closing).toHaveBeenCalledTimes(1);
  } finally { release.resolve(); await cleanup; closing.mockRestore(); }
}, 60_000);

test("shutdown retains actual cleanup rejection instead of acknowledging completion as success", async () => {
  const host = {};
  const entered = deferred();
  const release = deferred();
  const failure = new Error("late terminal rejection");
  const running = runPostCommitSessionCleanup(host, [{ action: "terminal", sessionId: "s", work: async () => { entered.resolve(); await release.promise; throw failure; } }]);
  await entered.promise;
  beginSessionCleanupShutdown(host);
  release.resolve();
  await running;
  await awaitSessionCleanupShutdown(host, 1000);
  expect(postCommitSessionCleanupStatus(host).failures[0]?.error).toBe(failure);
});

test("verified inline release acknowledges the same durable intent as background collection", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const host = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const file = await host.attach({ caller: ann, sessionId: session.id, name: "owned.txt", mediaType: "text/plain", data });
  await host.deleteSession({ caller: ann, sessionId: session.id });
  expect(await store.head("acme", file.storeKey)).toBeNull();
  const intent = await host.withEnv(env => env.uow.pluginData.get({ tenant: "default", plugin: "session-file-cleanup", collection: "blobs", scopeKind: "global", scopeId: "" }, JSON.stringify(["acme", file.sha256, file.storeKey])));
  expect(intent?.data).toMatchObject({ phase: "cleaned", ownership: "creation", attempts: 1 });
  expect((await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", file.sha256))))?.data["state"]).toMatchObject({ phase: "deleted" });
  expect(await host.collectFiles()).toMatchObject({ released: 0 });
});

test("a deletion claimed before reattachment fences the new generation through actual completion", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const host = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const file = await host.attach({ caller: ann, sessionId: session.id, name: "old.txt", mediaType: "text/plain", data });
  const before = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", file.sha256)));
  await host.deleteFile({ caller: ann, fileId: file.id });
  const entered = deferred();
  const release = deferred();
  const nativeDelete = store.deleteOwned.bind(store);
  const deleting = spyOn(store, "deleteOwned").mockImplementation(async (tenant, key, proof) => {
    const result = await nativeDelete(tenant, key, proof);
    entered.resolve();
    await release.promise;
    return result;
  });
  const putting = spyOn(store, "put");
  const collecting = host.collectFiles();
  try {
    await withTimeout(1, () => entered.promise);
    await expect(host.attach({ caller: ann, sessionId: session.id, name: "blocked.txt", mediaType: "text/plain", data })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
    expect(putting).not.toHaveBeenCalled();
  } finally { release.resolve(); await collecting; deleting.mockRestore(); putting.mockRestore(); }
  const replacement = await host.attach({ caller: ann, sessionId: session.id, name: "new.txt", mediaType: "text/plain", data });
  const after = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", file.sha256)));
  expect(after?.data["generation"]).not.toBe(before?.data["generation"]);
  expect(await store.head("acme", replacement.storeKey)).not.toBeNull();
  expect(await host.collectFiles()).toMatchObject({ released: 0 });
}, 60_000);

test("two hosts collecting the same durable generation perform one physical delete", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const first = await open(dir, undefined, { files: store, traceEnabled: false });
  const secondStore = new LocalFileStore({ directory: join(dir, "blobs") });
  const second = await open(dir, undefined, { files: secondStore, traceEnabled: false });
  const session = await create(first);
  const file = await first.attach({ caller: ann, sessionId: session.id, name: "one.txt", mediaType: "text/plain", data });
  await first.deleteFile({ caller: ann, fileId: file.id });
  const entered = deferred();
  const release = deferred();
  const nativeDelete = store.deleteOwned.bind(store);
  const deleting = spyOn(store, "deleteOwned").mockImplementation(async (tenant, key, proof) => { entered.resolve(); await release.promise; return await nativeDelete(tenant, key, proof); });
  const competing = spyOn(secondStore, "deleteOwned");
  const collecting = first.collectFiles();
  try {
    await withTimeout(1, () => entered.promise);
    expect(await second.collectFiles()).toMatchObject({ released: 0 });
    expect(competing).not.toHaveBeenCalled();
  } finally { release.resolve(); await collecting; deleting.mockRestore(); competing.mockRestore(); }
  expect(await store.head("acme", file.storeKey)).toBeNull();
  expect(await second.collectFiles()).toMatchObject({ released: 0 });
}, 60_000);

test("a committed writer claim survives restart and cannot expire into permission to delete", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const first = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(first);
  const file = await first.attach({ caller: ann, sessionId: session.id, name: "old.txt", mediaType: "text/plain", data });
  await first.withEnv(env => registerBlobWriter(env.uow, store, { tenant: "acme", data, sha256: file.sha256 }, "crashed-before-put"));
  await stop(first);
  const second = await open(dir, undefined, { files: new LocalFileStore({ directory: join(dir, "blobs") }), traceEnabled: false });
  await second.deleteSession({ caller: ann, sessionId: session.id });
  for (let pass = 0; pass < 2; pass += 1) expect(await second.collectFiles()).toMatchObject({ released: 0 });
  expect(await store.head("acme", file.storeKey)).not.toBeNull();
  const claim = await second.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", file.sha256)));
  expect(claim?.data["state"]).toMatchObject({ phase: "open", writers: [expect.objectContaining({ owner: "crashed-before-put" })] });
}, 60_000);

test("an uncertain delete claim survives restart and refuses physical retry and generation reuse", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const first = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(first);
  const file = await first.attach({ caller: ann, sessionId: session.id, name: "old.txt", mediaType: "text/plain", data });
  await first.deleteFile({ caller: ann, fileId: file.id });
  await first.withEnv(async env => {
    const row = await env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", file.sha256));
    if (row === null) throw new Error("missing creation proof");
    await env.uow.pluginData.update(BLOB_OWNERSHIP_KEY, row.id, { ...row.data, state: { phase: "deleting", operationId: "crashed-io" } }, row.version);
  });
  await stop(first);
  const second = await open(dir, undefined, { files: store, traceEnabled: false });
  const deleting = spyOn(store, "deleteOwned");
  try {
    expect(await second.collectFiles()).toMatchObject({ released: 0 });
    expect(deleting).not.toHaveBeenCalled();
    await expect(second.attach({ caller: ann, sessionId: session.id, name: "new.txt", mediaType: "text/plain", data })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  } finally { deleting.mockRestore(); }
}, 60_000);

test("one lost inline acknowledgement does not skip another blob and recovers without repeated I/O", async () => {
  const dir = await folder();
  const store = new LocalFileStore({ directory: join(dir, "blobs") });
  const first = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(first);
  const a = await first.attach({ caller: ann, sessionId: session.id, name: "a.txt", mediaType: "text/plain", data });
  const b = await first.attach({ caller: ann, sessionId: session.id, name: "b.txt", mediaType: "text/plain", data: new TextEncoder().encode("other blob") });
  await first.deleteFile({ caller: ann, fileId: a.id });
  await first.deleteFile({ caller: ann, fileId: b.id });
  const report = await first.withEnv(async env => {
    const update = env.uow.pluginData.update.bind(env.uow.pluginData);
    const ack = spyOn(env.uow.pluginData, "update").mockImplementation(async (key, id, next, version, meta) => {
      if (key.collection === "blobs" && next["storeKey"] === a.storeKey && next["phase"] === "cleaned") return null;
      return await update(key, id, next, version, meta);
    });
    try { return await collectFileBlobs(env, { limit: 10 }); } finally { ack.mockRestore(); }
  });
  expect(report).toMatchObject({ released: 1 });
  expect(report.failed).toHaveLength(1);
  expect(await store.head("acme", a.storeKey)).toBeNull();
  expect(await store.head("acme", b.storeKey)).toBeNull();
  await stop(first);
  const second = await open(dir, undefined, { files: store, traceEnabled: false });
  const deleting = spyOn(store, "deleteOwned");
  try {
    expect(await second.collectFiles()).toMatchObject({ released: 0 });
    expect(deleting).not.toHaveBeenCalled();
    const intent = await second.withEnv(env => env.uow.pluginData.get({ tenant: "default", plugin: "session-file-cleanup", collection: "blobs", scopeKind: "global", scopeId: "" }, JSON.stringify(["acme", a.sha256, a.storeKey])));
    expect(intent?.data["phase"]).toBe("cleaned");
  } finally { deleting.mockRestore(); }
}, 60_000);

test("replacement of the configured directory retains both original and replacement generations", async () => {
  const dir = await folder();
  const root = join(dir, "blobs");
  const store = new LocalFileStore({ directory: root });
  const host = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const file = await host.attach({ caller: ann, sessionId: session.id, name: "owned.txt", mediaType: "text/plain", data });
  await host.deleteFile({ caller: ann, fileId: file.id });
  await rename(root, join(dir, "original-blobs"));
  await store.put({ tenant: "acme", data });
  expect(await host.collectFiles()).toMatchObject({ released: 0 });
  expect(await store.head("acme", file.storeKey)).not.toBeNull();
  expect(await new LocalFileStore({ directory: join(dir, "original-blobs") }).head("acme", file.storeKey)).not.toBeNull();
});

test("S3 cleanup identity is a nonsecret stable namespace and never resolves credentials", async () => {
  const options = { bucket: "fixture-bucket", endpoint: "http://127.0.0.1:19000", region: "us-east-1", prefix: "owned/", credentials: async () => { throw new Error("identity must not resolve credentials"); } };
  const identity = await new S3FileStore(options).cleanupIdentity();
  expect(identity).toBe(await new S3FileStore({ ...options, endpoint: options.endpoint + "/" }).cleanupIdentity());
  expect(identity).not.toBe(await new S3FileStore({ ...options, prefix: "replacement/" }).cleanupIdentity());
  expect(await new S3FileStore({ ...options, prefix: "ambiguous-prefix" }).cleanupIdentity()).toBeNull();
});

test("same-key replacement remains intact when the old memory object generation is collected", async () => {
  const store = new MemoryFileStore();
  const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const file = await host.attach({ caller: ann, sessionId: session.id, name: "old.txt", mediaType: "text/plain", data });
  await host.deleteFile({ caller: ann, fileId: file.id });
  await store.delete("acme", file.storeKey);
  await store.put({ tenant: "acme", data });
  const deleting = spyOn(store, "delete");
  const collectingNative = spyOn(store, "deleteOwned");
  try {
    expect(await host.collectFiles()).toMatchObject({ released: 0 });
    expect(deleting).not.toHaveBeenCalled();
    expect(collectingNative).toHaveBeenCalledTimes(1);
    expect(await store.head("acme", file.storeKey)).not.toBeNull();
  } finally { deleting.mockRestore(); collectingNative.mockRestore(); }
});

for (const backend of ["memory", "local"] as const) {
test("independent databases sharing a " + backend + " backend cannot delete each other's admitted object", async () => {
  const localRoot = join(await folder(), "blobs");
  const store = backend === "memory" ? new MemoryFileStore() : new LocalFileStore({ directory: localRoot });
  const otherStore = backend === "local" ? new LocalFileStore({ directory: localRoot }) : store;
  const first = await open(await folder(), undefined, { files: store, traceEnabled: false });
  const second = await open(await folder(), undefined, { files: otherStore, traceEnabled: false });
  const a = await create(first);
  const b = await create(second);
  const old = await first.attach({ caller: ann, sessionId: a.id, name: "a.txt", mediaType: "text/plain", data });
  const live = await second.attach({ caller: ann, sessionId: b.id, name: "b.txt", mediaType: "text/plain", data });
  await first.deleteSession({ caller: ann, sessionId: a.id });
  expect(await store.head("acme", old.storeKey)).not.toBeNull();
  const read = await second.readFile({ caller: ann, fileId: live.id });
  expect(new Uint8Array(await new Response(read.stream).arrayBuffer())).toEqual(data);
});

}

test("unconditional local cleanup never removes a replacement object at the same canonical key", async () => {
  const dir = await folder();
  const root = join(dir, "blobs");
  const store = new LocalFileStore({ directory: root });
  const host = await open(dir, undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const file = await host.attach({ caller: ann, sessionId: session.id, name: "old.txt", mediaType: "text/plain", data });
  await host.deleteFile({ caller: ann, fileId: file.id });
  const replacement = new TextEncoder().encode("replacement outside the old generation");
  await writeFile(join(root, file.storeKey), replacement);
  const deleting = spyOn(store, "delete");
  const collectingNative = spyOn(store, "deleteOwned");
  try {
    expect(await host.collectFiles()).toMatchObject({ released: 0 });
    expect(deleting).not.toHaveBeenCalled();
    expect(collectingNative).toHaveBeenCalledTimes(1);
    expect(await readFile(join(root, file.storeKey))).toEqual(Buffer.from(replacement));
  } finally { deleting.mockRestore(); collectingNative.mockRestore(); }
});

test("an S3 namespace without conditional generation deletion is retained without network I/O", async () => {
  class UnversionedS3 extends S3FileStore {
    private readonly bytes = new MemoryFileStore();
    override async put(input: Parameters<MemoryFileStore["put"]>[0]) {
      const { cleanupOwnership: _admission, ...legacy } = input;
      return await this.bytes.put(legacy);
    }
    override async head(tenant: string, key: string) { return await this.bytes.head(tenant, key); }
    override async delete(tenant: string, key: string) { return await this.bytes.delete(tenant, key); }
  }
  const store = new UnversionedS3({ endpoint: "http://127.0.0.1:19000", bucket: "fixture", region: "us-east-1", prefix: "owned/" });
  const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const file = await host.attach({ caller: ann, sessionId: session.id, name: "owned.txt", mediaType: "text/plain", data });
  const deleting = spyOn(store, "delete");
  try {
    await host.deleteSession({ caller: ann, sessionId: session.id });
    expect(deleting).not.toHaveBeenCalled();
    expect(await store.head("acme", file.storeKey)).not.toBeNull();
  } finally { deleting.mockRestore(); }
});

for (const certainty of ["settled", "ambiguous"] as const) {
  test(`a ${certainty} failed put releases only a proven-settled writer`, async () => {
    class FailedPut extends MemoryFileStore {
      override cleanupWriteFailureSettled() { return certainty === "settled"; }
      override async put(_input: Parameters<MemoryFileStore["put"]>[0]): Promise<never> { throw new Error("fixture put failed"); }
    }
    const store = new FailedPut();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
    const session = await create(host);
    await expect(host.attach({ caller: ann, sessionId: session.id, name: "failed.txt", mediaType: "text/plain", data })).rejects.toThrow("fixture put failed");
    const sha = createHash("sha256").update(data).digest("hex");
    const claim = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", sha)));
    expect(claim?.data["state"]).toMatchObject({ phase: "open", writers: certainty === "settled" ? [] : [expect.objectContaining({ owner: "attachment:" + session.id })] });
  });
}

test("confirmed publication rollback releases the writer and preserves an orphan cleanup intent", async () => {
  const store = new MemoryFileStore();
  const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  await host.withEnv(async env => {
    const publishing = spyOn(env.uow.sessionFiles, "add").mockRejectedValue(new Error("fixture publication failed"));
    try { await expect(attachFile(env, { caller: ann, sessionId: session.id, name: "failed.txt", mediaType: "text/plain", data })).rejects.toThrow("fixture publication failed"); }
    finally { publishing.mockRestore(); }
  });
  const sha = createHash("sha256").update(data).digest("hex");
  const claim = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", sha)));
  expect(claim?.data["state"]).toMatchObject({ phase: "open", writers: [] });
  expect(await host.listFiles({ caller: ann, sessionId: session.id })).toEqual([]);
  expect(await host.collectFiles()).toMatchObject({ released: 1 });
});

test("bounded discovery and ticket rotation make progress beyond blocked oldest blobs", async () => {
  const store = new MemoryFileStore();
  const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
  const session = await create(host);
  const rows: { file: Awaited<ReturnType<IHost["attach"]>>; bytes: Uint8Array }[] = [];
  for (const value of ["one", "two", "three"]) {
    const bytes = new TextEncoder().encode(value);
    const file = await host.attach({ caller: ann, sessionId: session.id, name: value + ".txt", mediaType: "text/plain", data: bytes });
    rows.push({ file, bytes });
  }
  rows.sort((a, b) => a.file.sha256.localeCompare(b.file.sha256));
  const [first, second, later] = rows;
  if (first === undefined || second === undefined || later === undefined) throw new Error("missing fairness fixtures");
  for (const row of [first, second]) await host.withEnv(env => registerBlobWriter(env.uow, store, { tenant: "acme", data: row.bytes, sha256: row.file.sha256 }, "blocked-writer"));
  for (const row of rows) await host.deleteFile({ caller: ann, fileId: row.file.id });
  expect(await host.collectFiles(2)).toMatchObject({ examined: 2, released: 0 });
  expect(await host.collectFiles(2)).toMatchObject({ released: 1 });
  expect(await store.head("acme", later.file.storeKey)).toBeNull();
  for (const row of [first, second]) expect(await store.head("acme", row.file.storeKey)).not.toBeNull();
});

for (const failure of ["put", "publication"] as const) {
  test(`plugin file ${failure} failure settles the writer only after proven completion or rollback`, async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false, withData: true });
    const api = dataOf(host.kernel.root as unknown as Context);
    const docs = await api.collection("p", { name: "doc", scopes: ["user"], schema_version: 1, schema: { type: "object" }, fields: { attachment: { type: "file" } }, file: {} });
    const scope = { kind: "user", id: "u1" } as const;
    await docs.create({}, { scope, id: "a" });
    const key = { tenant: "default", plugin: "p", collection: "doc", scopeKind: "user", scopeId: "u1" } as const;
    const put = store.put.bind(store);
    const failing = spyOn(store, "put").mockImplementationOnce(async input => {
      if (failure === "put") throw new Error("fixture plugin put failed");
      const blob = await put(input);
      await host.withEnv(env => env.uow.pluginData.delete(key, "a"));
      return blob;
    });
    try {
      const attempt = docs.files.put("a", "attachment", scope, { data, name: "fixture.txt", mediaType: "text/plain" });
      if (failure === "put") await expect(attempt).rejects.toThrow("fixture plugin put failed");
      else await expect(attempt).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
      const sha = createHash("sha256").update(data).digest("hex");
      const claim = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(scopedTenant("default", "p", "doc"), sha)));
      expect(claim?.data["state"]).toMatchObject({ phase: "open", writers: [] });
      expect(await docs.files.list("a", "attachment", scope)).toEqual([]);
      if (failure === "publication") expect(await host.collectFiles()).toMatchObject({ released: 1 });
    } finally { failing.mockRestore(); }
  });
}


for (const outcome of ["retained", "retry", "recovered"] as const) {
  test("blob " + outcome + " CAS failure never reports an unpersisted acknowledgement", async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
    const session = await create(host);
    const file = await host.attach({ caller: ann, sessionId: session.id, name: "ack.txt", mediaType: "text/plain", data });
    await host.deleteFile({ caller: ann, fileId: file.id });
    if (outcome === "recovered") await store.delete(file.tenant, file.storeKey);
    if (outcome === "recovered") await host.withEnv(async env => {
      const key = blobOwnershipId(file.tenant, file.sha256);
      const claim = await env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, key);
      if (!claim) throw new Error("missing fixture ownership");
      await env.uow.pluginData.update(BLOB_OWNERSHIP_KEY, key, { ...claim.data, state: { phase: "deleted" } }, claim.version);
    });
    const native = outcome === "retained"
      ? spyOn(store, "cleanupIdentity").mockResolvedValue("replacement")
      : outcome === "retry" ? spyOn(store, "delete").mockRejectedValue(new Error("fixture deletion rejection")) : null;
    try {
      const report = await host.withEnv(env => {
        const repository = new Proxy(env.uow.pluginData, { get(target, property) {
          if (property === "update") return async (...args: Parameters<typeof target.update>) => {
            if (args[0].collection === "blobs" && (args[2]["phase"] === "retained" || args[2]["phase"] === "cleaned" || args[2]["attempts"] === 1)) return null;
            return target.update(...args);
          };
          const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
        } });
        const uow = new Proxy(env.uow, { get(target, property) { return property === "pluginData" ? repository : Reflect.get(target, property); } });
        return releaseFileBlobs({ ...env, uow }, [{ tenant: file.tenant, sha256: file.sha256, storeKey: file.storeKey }]);
      });
      expect(report).toMatchObject({ released: 0, kept: 0 });
      expect(report.failed).toHaveLength(1);
      expect(report.failed[0]?.error).toMatchObject({ code: AiErrorCode.VersionConflict });
    } finally { native?.mockRestore(); }
  });
}

for (const source of ["browser", "computer"] as const) {
  for (const pending of [false, true]) {
    test(source + " deletion inspects captures after the first page: pending=" + pending, async () => {
      const host = await open(await folder(), undefined, { traceEnabled: false });
      const session = await create(host);
      const cursors: (string | undefined)[] = [];
      // A repository boundary fixture: deletion only observes these record fields.
      const records = Array.from({ length: 201 }, (_, index) => ({
        id: "capture-" + String(index).padStart(3, "0"), kind: "capture", tenant: session.tenant,
        candidate: { sha256: index.toString(16).padStart(64, "0") }, nativeRelease: "released",
        state: pending && index === 200 ? { phase: "staged" } : { phase: "ready", blobKey: "fixture/" + index },
      }));
      const deleting = host.withEnv(env => {
        const name = source === "browser" ? "browserAutomation" : "computerAutomation";
        const repository = new Proxy(env.uow[name], { get(target, property) {
          if (property === "list") return async (kind: string, _sessionId: string, limit: number, afterId?: string) => {
            if (kind !== "capture") return [];
            cursors.push(afterId);
            return records.filter(record => afterId === undefined || record.id > afterId).slice(0, limit);
          };
          const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
        } });
        const uow = new Proxy(env.uow, { get(target, property) { return property === name ? repository : Reflect.get(target, property); } });
        return deleteSession({ ...env, uow }, { caller: ann, sessionId: session.id });
      });
      if (pending) await expect(deleting).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
      else expect((await deleting).fileBlobs).toHaveLength(201);
      expect(cursors).toContain("capture-199");
    });
  }
}

for (const source of ["capture-reconcile", "native-put"] as const) {
  test(source + " owns shutdown until its actual work settles", async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
    const entered = deferred(), release = deferred();
    const native = source === "native-put" ? spyOn(store, "put").mockImplementation(async input => {
      entered.resolve(); await release.promise; return new MemoryFileStore().put(input);
    }) : null;
    const activity = source === "capture-reconcile"
      ? withSessionCleanupActivity(work => host.withEnv(work), async () => { entered.resolve(); await release.promise; })
      : host.withEnv(async env => env.beginCleanupActivity).then(begin => putOwnedBlob(work => host.withEnv(env => work(env.uow)), store, { tenant: "acme", data }, "fixture", begin));
    try {
      await entered.promise;
      await expect(host.dispose()).rejects.toBeInstanceOf(SessionCleanupShutdownPending);
      release.resolve(); await activity;
      await stop(host);
    } finally { release.resolve(); await activity.catch(() => undefined); native?.mockRestore(); }
  }, 60_000);
}

for (const source of ["sweep", "put"] as const) {
  test("plugin " + source + " remains mounted through shutdown and stops admission", async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false, withData: true });
    const api = dataOf(host.kernel.root as unknown as Context);
    const docs = await api.collection("p", { name: "doc", scopes: ["user"], schema_version: 1, schema: { type: "object" }, fields: { attachment: { type: "file" } }, file: {} });
    const scope = { kind: "user", id: "u1" } as const;
    await docs.create({}, { scope, id: "a" });
    if (source === "sweep") {
      await docs.files.put("a", "attachment", scope, { data, name: "fixture.txt", mediaType: "text/plain" });
      await docs.files.delete("a", "attachment", scope);
    }
    const entered = deferred(), release = deferred();
    const put = store.put.bind(store), remove = store.deleteOwned.bind(store);
    const native = source === "put" ? spyOn(store, "put").mockImplementation(async input => {
      entered.resolve(); await release.promise; return put(input);
    }) : spyOn(store, "deleteOwned").mockImplementation(async (...args) => {
      entered.resolve(); await release.promise; return remove(...args);
    });
    const activity = source === "put" ? docs.files.put("a", "attachment", scope, { data, name: "fixture.txt", mediaType: "text/plain" }) : api.sweepFiles({ graceSeconds: 0 });
    try {
      await entered.promise;
      if (source === "sweep") expect(api.sweepFiles({ graceSeconds: 0 })).toBe(activity);
      await expect(host.dispose()).rejects.toBeInstanceOf(SessionCleanupShutdownPending);
      await expect(api.sweepFiles()).rejects.toThrow("admission is closed");
      release.resolve(); await activity;
      await stop(host);
    } finally { release.resolve(); await activity.catch(() => undefined); native.mockRestore(); }
  }, 60_000);
}


for (const failedCollection of ["ownership", "blobs", "writer-settlements"] as const) {
test("lost writer settlement acknowledgement in " + failedCollection + " replays its durable terminal fact", async () => {
  const store = new MemoryFileStore();
  const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
  const sha256 = createHash("sha256").update(data).digest("hex");
  const write = await host.withEnv(env => registerBlobWriter(env.uow, store, { tenant: "acme", data, sha256 }, "failed-put-fixture"));
  const warning = spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const settled = await host.withEnv(env => {
      const repository = new Proxy(env.uow.pluginData, { get(target, property) {
        if (property === "update") return async (...args: Parameters<typeof target.update>) => args[0].collection === failedCollection ? null : target.update(...args);
        if (property === "create") return async (...args: Parameters<typeof target.create>) => args[0].collection === "blobs" && failedCollection === "blobs" ? null : target.create(...args);
        const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
      } });
      const uow = new Proxy(env.uow, { get(target, property) { return property === "pluginData" ? repository : Reflect.get(target, property); } });
      return settleBlobWriterFailure(uow, write, { kind: "put_failed", error: new Error("proven failed put") });
    });
    expect(settled).toBe(false);
    const claim = () => host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", sha256)));
    expect((await claim())?.data["state"]).toMatchObject({ phase: "open", writers: [{ token: write.token, owner: write.owner }] });
    await host.collectFiles();
    expect((await claim())?.data["state"]).toMatchObject({ phase: "open", writers: [] });
  } finally { warning.mockRestore(); }
});
}


for (const boundary of ["confirmed_rollback", "uncertain_rollback", "uncertain_commit"] as const) {
  test("owned blob publication settlement: " + boundary, async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
    const sha256 = createHash("sha256").update(data).digest("hex");
    let transactions = 0;
    const transaction = async <T>(work: (uow: SessionEnv["uow"]) => Promise<T>): Promise<T> => {
      const publication = ++transactions === 2;
      return host.withEnv(async env => {
        const repository = new Proxy(env.uow.pluginData, { get(target, property) {
          if (property === "update") return async (...args: Parameters<typeof target.update>) => {
            if (publication && boundary !== "uncertain_commit" && args[0].collection === "ownership") throw new Error("fixture publication failure");
            return target.update(...args);
          };
          const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
        } });
        const uow = new Proxy(env.uow, { get(target, property) {
          if (property === "pluginData") return repository;
          if (property === "rollback" && publication && boundary === "uncertain_rollback") return async () => { throw new Error("fixture rollback unknown"); };
          const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
        } });
        const result = await work(uow);
        if (publication && boundary === "uncertain_commit") throw new Error("fixture outer commit unknown");
        return result;
      });
    };
    await expect(putOwnedBlob(transaction, store, { tenant: "acme", data }, "staged-fixture")).rejects.toThrow();
    const row = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", sha256)));
    expect(row?.data["state"]).toMatchObject(boundary === "confirmed_rollback" ? { phase: "open", writers: [] } : { phase: "open", writers: [{ owner: "staged-fixture" }] });
    const report = await host.collectFiles();
    expect(report.released).toBe(boundary === "confirmed_rollback" ? 1 : 0);
  });
}

for (const boundary of ["initial_identity", "claimed_identity", "changed_identity", "uncertain_invocation", "restore_cas"] as const) {
  test("blob deletion identity boundary: " + boundary, async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
    const session = await create(host);
    const file = await host.attach({ caller: ann, sessionId: session.id, name: "identity.txt", mediaType: "text/plain", data });
    await host.deleteFile({ caller: ann, fileId: file.id });
    const identity = await store.cleanupIdentity();
    let reads = 0;
    const checking = spyOn(store, "cleanupIdentity").mockImplementation(async () => {
      reads += 1;
      if (boundary === "initial_identity" && reads === 1 || (boundary === "claimed_identity" || boundary === "restore_cas") && reads === 2) throw new Error("fixture identity temporarily unavailable");
      return boundary === "changed_identity" && reads === 2 ? "replacement-store" : identity;
    });
    const remove = store.deleteOwned.bind(store);
    const deleting = spyOn(store, "deleteOwned").mockImplementation(async (...args) => {
      if (boundary === "uncertain_invocation") throw new Error("fixture native completion unknown");
      return remove(...args);
    });
    const certainty = spyOn(store, "cleanupFailureSettled").mockReturnValue(false);
    try {
      const report = await host.withEnv(env => {
        const repository = new Proxy(env.uow.pluginData, { get(target, property) {
          if (property === "update") return async (...args: Parameters<typeof target.update>) => {
            const state = args[2]["state"] as { phase?: unknown } | undefined;
            if (boundary === "restore_cas" && args[0].collection === "ownership" && state?.phase === "open") return null;
            return target.update(...args);
          };
          const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
        } });
        const uow = new Proxy(env.uow, { get(target, property) { return property === "pluginData" ? repository : Reflect.get(target, property); } });
        return collectFileBlobs({ ...env, uow }, { limit: 64 });
      });
      expect(report.released).toBe(0);
      expect(report.failed).toHaveLength(1);
      expect(deleting).toHaveBeenCalledTimes(boundary === "uncertain_invocation" ? 1 : 0);
      const row = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(file.tenant, file.sha256)));
      const phase = boundary === "changed_identity" ? "retained" : boundary === "uncertain_invocation" || boundary === "restore_cas" ? "deleting" : "open";
      expect(row?.data["state"]).toMatchObject({ phase });
      if (boundary === "initial_identity" || boundary === "claimed_identity") {
        checking.mockRestore();
        const retry = await host.withEnv(env => collectOwnedFileBlobs(env.uow, store, { limit: 64 }, env.clock.now().getTime() + 60_000));
        expect(retry.released).toBe(1);
      }
    } finally { checking.mockRestore(); deleting.mockRestore(); certainty.mockRestore(); }
  });
}


for (const rejection of [null, undefined]) {
  test("a native delete rejected with " + String(rejection) + " cannot acknowledge success", async () => {
    const store = new MemoryFileStore();
    const host = await open(await folder(), undefined, { files: store, traceEnabled: false });
    const session = await create(host);
    const file = await host.attach({ caller: ann, sessionId: session.id, name: "rejection.txt", mediaType: "text/plain", data });
    await host.deleteFile({ caller: ann, fileId: file.id });
    const failure = spyOn(store, "deleteOwned").mockRejectedValue(rejection);
    const certainty = spyOn(store, "cleanupFailureSettled").mockReturnValue(false);
    try {
      const report = await host.collectFiles();
      expect(report).toMatchObject({ released: 0, rowsPurged: 0, kept: 1 });
      expect(report.failed).toHaveLength(1);
      expect(report.failed[0]?.error).toBe(rejection);
      const ownership = await host.withEnv(env => env.uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(file.tenant, file.sha256)));
      expect(ownership?.data["state"]).toMatchObject({ phase: "deleting" });
      expect(await store.head(file.tenant, file.storeKey)).not.toBeNull();
    } finally { failure.mockRestore(); certainty.mockRestore(); }
  });
}
