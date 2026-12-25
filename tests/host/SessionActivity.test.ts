import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionActivity } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

test("a process started by the process tools counts until it exits, and both changes are published", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-activity-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [BuiltinTool.ProcessStart, BuiltinTool.ProcessStop] } },
    ] as never,
  });
  hosts.push(host);
  const { session } = await host.createSession({ caller: ann });
  const extras = { conversationId: session.id.replaceAll("-", ""), caller: ann };
  const call = async (tool: string, input: Record<string, unknown>) =>
    JSON.parse((await host.kernel.root.tools.get(tool)!.handler!(input, { extras } as never)) as string) as { id: string };
  const bus = await host.bus();
  const published = async () =>
    (await bus.read([EventType.ProcessStarted, EventType.ProcessExited], 0, 10)).events.map((event) => [event.type, event.data["session_id"]]);
  const until = async (done: () => Promise<boolean>) => {
    for (const end = Date.now() + 10_000; !(await done()); await Bun.sleep(20)) {
      if (Date.now() > end) throw new Error("STALE: the event was not published");
    }
  };

  const started = await call(BuiltinTool.ProcessStart, { command: "sleep 30" });
  await until(async () => (await published()).length === 1);
  expect(await host.listSessionActivity({ caller: ann })).toEqual([{ sessionId: session.id, projectId: null, activity: SessionActivity.Background }]);

  await call(BuiltinTool.ProcessStop, { id: started.id, grace_seconds: 0 });
  await until(async () => (await published()).length === 2);
  expect(await published()).toEqual([[EventType.ProcessStarted, session.id], [EventType.ProcessExited, session.id]]);
  expect(await host.listSessionActivity({ caller: ann })).toEqual([]);
}, 60_000);
