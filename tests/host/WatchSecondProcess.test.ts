import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { ChangeGap, DomainChange, IHost } from "@agent-harness/host";

// A second process writes through the real repositories; the host's watches hear each write in order, within the bus wake-up interval.

const ann = AiCallerSchema.parse({ id: "ann" });
const WAKE_MS = 1000; // StoredBus default `pollMs`: the host does not set it
const TOLERANCE_MS = 1500;
const dirs: string[] = [];
const hosts: IHost[] = [];
let child: ReturnType<typeof Bun.spawn> | null = null;

afterEach(async () => {
  child?.kill();
  child = null;
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

async function open(): Promise<{ host: IHost; url: string }> {
  const dir = mkdtempSync(join(tmpdir(), "host-p2-"));
  dirs.push(dir);
  const url = `libsql:${dir.replaceAll("\\", "/")}/host.db`;
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  return { host, url };
}

type Heard = { readonly line: string; readonly seq: number; readonly at: number; readonly id: string };

const lineOf = (item: DomainChange): { line: string; id: string } => {
  if (item.kind === "session") {
    return { line: `session:${item.change}`, id: item.sessionId };
  }
  if (item.kind === "approval") {
    return { line: `approval:${item.change}`, id: item.sessionId };
  }
  return { line: item.kind, id: "" };
};

describe("a second process writing to the store", () => {
  test("each write reaches host.changes() in order, with a seq, within two wake-up intervals; a delete of an unlisted session is reported", async () => {
    const { host, url } = await open();
    const head = await (await host.bus()).head();
    const abort = new AbortController();
    const heard: Heard[] = [];
    const reading = (async () => {
      for await (const item of host.changes({ after: head, signal: abort.signal }) as AsyncIterable<DomainChange | ChangeGap>) {
        if (item.kind === "gap") {
          continue;
        }
        heard.push({ ...lineOf(item), seq: item.seq, at: Date.now() });
        if (item.kind === "session" && item.change === "deleted") {
          return;
        }
      }
    })();

    child = Bun.spawn(["bun", join(import.meta.dir, "WatchWriter.ts"), url], { stdout: "pipe", stderr: "pipe" });
    const stale = setTimeout(() => abort.abort(), 20_000);
    const out = await new Response(child.stdout as ReadableStream).text();
    const done = JSON.parse(out.trim().split("\n").pop() ?? "{}") as { kept: string; gone: string; doneAt: number };
    await reading;
    clearTimeout(stale);
    abort.abort();

    const subsequence = [
      ["session:created", done.kept],
      ["session:updated", done.kept],
      ["approval:raised", done.kept],
      ["session:deleted", done.gone],
    ] as const;
    let from = 0;
    for (const [line, id] of subsequence) {
      const at = heard.findIndex((one, index) => index >= from && one.line === line && one.id === id);
      expect(`${line} ${id} ${at >= 0 ? "heard" : "missing"}`).toBe(`${line} ${id} heard`);
      from = at + 1;
    }
    expect(heard.every((one) => one.seq > 0)).toBe(true);
    expect(heard.map((one) => one.seq)).toEqual([...heard.map((one) => one.seq)].sort((a, b) => a - b));
    expect((heard.at(-1)?.at ?? 0) - done.doneAt).toBeLessThanOrEqual(2 * WAKE_MS + TOLERANCE_MS);
  }, 30_000);
});

describe("sessions.watch over the API", () => {
  test("a session committed late with an older updated_at than one already delivered is still delivered", async () => {
    const { host } = await open();
    const abort = new AbortController();
    const context = { host, caller: { caller: ann, tenant: "default", scopes: ["*"] }, signal: abort.signal } as unknown as CallContext;
    await host.createSession({ caller: ann }); // so the head is a valid cursor (a positive seq)
    const head = await (await host.bus()).head();
    const first = (await host.createSession({ caller: ann })).session;
    const later = (await host.createSession({ caller: ann })).session;
    // written after `later` but stamped before `first`: a mark on updated_at would have passed it
    await host.withEnv((env) => env.uow.sessions.add({ ...first, id: "late-old", createdAt: new Date(0), updatedAt: new Date(0) }));

    const stream = HOST_STREAMS["sessions.watch"]!(context, { after: String(head) });
    const ids: string[] = [];
    const timer = setTimeout(() => abort.abort(), 8000);
    try {
      for await (const item of stream) {
        const one = item.event as { change: string; session: { id: string } };
        if (one.change === "created") {
          ids.push(one.session.id);
        }
        if (one.session.id === "late-old") {
          break;
        }
      }
    } finally {
      clearTimeout(timer);
    }
    expect(ids).toEqual([first.id, later.id, "late-old"]);
  }, 20_000);
});
