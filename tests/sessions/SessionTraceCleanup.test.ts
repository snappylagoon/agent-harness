import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deferred, withTimeout } from "@agent-harness/core/Async";
import { AiAgentEventKind } from "@agent-harness/agent/Authoring";
import type { TraceEvent } from "@agent-harness/sessions/Events";
import { LocalTraceStore, purgeTrace, readTrace, TraceWriter } from "@agent-harness/sessions/Trace";

// A controlled test adapter only. Production LocalTraceStore has no cross-host fence.
class OwnedTestStore extends LocalTraceStore {
  async withExclusiveSession<T>(_prefix: string, work: () => Promise<T>): Promise<T> { return work(); }
}
const dirs: string[] = [];
const writers: TraceWriter[] = [];
const data = new TextEncoder().encode('{"e":{"seq":1}}\n{"e":{"seq":2}}\n');
const event = { kind: AiAgentEventKind.ToolResult, seq: 1 } as unknown as TraceEvent;
const prefix = "sessions/session_123/";
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "session-trace-cleanup-"));
  dirs.push(dir);
  return dir;
}
function writer(store: LocalTraceStore, options: ConstructorParameters<typeof TraceWriter>[2] = {}) {
  const held = new TraceWriter(store, `${prefix}turn/1/`, options);
  writers.push(held);
  return held;
}
afterEach(async () => {
  for (const held of writers.splice(0)) await held.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

test("local purge defers without cross-host ownership even when the process has no writers", async () => {
  const store = new LocalTraceStore(await folder());
  await store.put(`${prefix}turn/1/api-events.jsonl`, data);
  await expect(purgeTrace({ store }, prefix)).rejects.toThrow("exclusive cross-host");
  expect(await store.list(prefix)).toHaveLength(1);
});

test("an exclusively owned test namespace excludes adjacent traces and actual provenance layout", async () => {
  const store = new OwnedTestStore(await folder());
  await store.put(`${prefix}turn/1/api-events.jsonl`, data);
  await store.put(`${prefix}turn/1/api-events.jsonl.part`, data);
  await store.put("sessions/session_1234/turn/1/api-events.jsonl", data);
  await store.put("provenance/turn_123.jsonl", data);
  expect(await purgeTrace({ store }, prefix)).toBe(2);
  expect(await purgeTrace({ store }, prefix)).toBe(0);
  expect(await store.list("sessions/session_1234/")).toHaveLength(1);
  expect(await store.get("provenance/turn_123.jsonl")).toEqual(data);
});

test.each(["", "sessions/", "sessions/session_123", "sessions/session_123/turn/", "sessions/../", "/sessions/session_123/", "sessions/a:b/", "sessions/a" + String.fromCharCode(92) + "b/"])("purge refuses noncanonical prefix %p", async value => {
  await expect(purgeTrace({ store: new LocalTraceStore(await folder()) }, value)).rejects.toThrow("invalid session trace prefix");
});

test.each(["", "../outside/", "sessions/../../outside/", "C:/outside/", "sessions/a" + String.fromCharCode(92) + ".." + String.fromCharCode(92) + "outside/", "sessions/CON/", "sessions/a./"])("local deletion refuses unsafe key %p", async value => {
  await expect(new LocalTraceStore(await folder()).deletePrefix(value)).rejects.toThrow();
});

test.each(["ancestor", "nested"])("local deletion rejects %s junctions and preserves their targets", async location => {
  const root = await folder();
  const outside = await folder();
  await mkdir(join(outside, "session_123"));
  await writeFile(join(outside, "session_123", "keep.jsonl"), data);
  const link = location === "ancestor" ? join(root, "sessions") : join(root, "sessions", "session_123", "turn", "link");
  if (location === "nested") await mkdir(join(root, "sessions", "session_123", "turn"), { recursive: true });
  await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
  await expect(new LocalTraceStore(root).deletePrefix(prefix)).rejects.toThrow("symbolic link");
  expect(await readFile(join(outside, "session_123", "keep.jsonl"))).toEqual(Buffer.from(data));
});

test.each(["return", "completion", "abort"])("readTrace owns its namespace through generator %s", async ending => {
  const store = new OwnedTestStore(await folder());
  await store.put(`${prefix}turn/1/api-events.jsonl`, data);
  const signal = new AbortController();
  const reader = readTrace(store, prefix, { signal: signal.signal });
  await reader.next();
  try {
    await expect(purgeTrace({ store }, prefix.toUpperCase().replace("SESSIONS", "sessions"))).rejects.toThrow("active reader");
    if (ending === "completion") while (!(await reader.next()).done) { /* consume */ }
    else if (ending === "abort") {
      signal.abort(new Error("reader cancelled"));
      await expect(reader.next()).rejects.toThrow("reader cancelled");
    } else await reader.return();
  } finally { await reader.return(); }
  expect(await purgeTrace({ store }, prefix)).toBe(1);
});

test("an idle writer retains case-folded ownership after leaving the open counter", async () => {
  const store = new OwnedTestStore(await folder());
  const held = writer(store, { flushSeconds: 0.001, idleSeconds: 0.001 });
  held.write(event);
  const deadline = Date.now() + 2000;
  while (held.isOpen && Date.now() < deadline) await Bun.sleep(5);
  expect(held.isOpen).toBe(false);
  await expect(purgeTrace({ store }, "sessions/SESSION_123/")).rejects.toThrow("active writer");
  await held.close();
  expect(await purgeTrace({ store }, prefix)).toBe(1);
});

test.each([false, true])("timed-out %s single-object writes own the namespace until actual completion", async singleObject => {
  const release = deferred();
  class SlowStore extends OwnedTestStore {
    override async put(key: string, value: Uint8Array) { await release.promise; await super.put(key, value); }
    override async append(key: string, value: Uint8Array, offset: number) { await release.promise; await super.append(key, value, offset); }
  }
  const store = new SlowStore(await folder());
  const held = writer(store, { singleObject, putTimeout: 0.001, flushSeconds: 60 });
  held.write(event);
  try {
    await held.close();
    await expect(purgeTrace({ store }, prefix)).rejects.toThrow("active writer");
  } finally { release.resolve(); }
  const deadline = Date.now() + 2000;
  while (held.protectsTrace && Date.now() < deadline) await Bun.sleep(5);
  expect(held.protectsTrace).toBe(false);
  await purgeTrace({ store }, prefix);
});

test("an outstanding purge blocks writers and readers until its actual failure", async () => {
  const entered = deferred();
  const release = deferred();
  class FailingStore extends OwnedTestStore {
    override async deletePrefix(): Promise<number> { entered.resolve(); await release.promise; throw new Error("offline"); }
  }
  const store = new FailingStore(await folder());
  const purging = expect(purgeTrace({ store }, prefix)).rejects.toThrow("offline");
  try {
    await entered.promise;
    expect(() => writer(store)).toThrow("purge is running");
    await expect(readTrace(store, prefix).next()).rejects.toThrow("purge is running");
    await expect(purgeTrace({ store }, prefix)).rejects.toThrow("already running");
  } finally { release.resolve(); }
  await purging;
  await writer(store).close();
});

test("generator return waits for an outstanding store read before releasing ownership", async () => {
  const entered = deferred();
  const release = deferred();
  class SlowReadStore extends OwnedTestStore {
    override async get(key: string) { entered.resolve(); await release.promise; return super.get(key); }
  }
  const store = new SlowReadStore(await folder());
  await store.put(`${prefix}turn/1/api-events.jsonl`, data);
  const reader = readTrace(store, prefix);
  const reading = reader.next();
  await entered.promise;
  const returning = reader.return();
  try { await expect(purgeTrace({ store }, prefix)).rejects.toThrow("active reader"); }
  finally { release.resolve(); await reading; await returning; }
  expect(await purgeTrace({ store }, prefix)).toBe(1);
});

test("a caller timeout cannot release a still-running purge gate", async () => {
  const release = deferred();
  const entered = deferred();
  class SlowPurgeStore extends OwnedTestStore {
    override async deletePrefix(value: string) { entered.resolve(); await release.promise; return super.deletePrefix(value); }
  }
  const store = new SlowPurgeStore(await folder());
  const purging = purgeTrace({ store }, prefix);
  await entered.promise;
  await expect(withTimeout(0.001, () => purging)).rejects.toThrow("no answer");
  try {
    expect(() => writer(store)).toThrow("purge is running");
    await expect(purgeTrace({ store }, prefix)).rejects.toThrow("already running");
  } finally { release.resolve(); await purging; }
  await writer(store).close();
});
