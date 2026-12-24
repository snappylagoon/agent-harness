import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-release-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    access: new OwnerOnly(),
    polling: { heartbeatSeconds: 5 },
    loops: { files: false, recovery: false },
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
}, 60_000);

test("deleting a session releases its tool owners", async () => {
  const host = await open();
  const id = (await host.createSession({ caller: ann, tenant: "acme" })).session.id;
  const internals = host as unknown as { toolOwners: Map<string, ReadonlyMap<string, string>> };
  internals.toolOwners.set(id, new Map([["tool", "plugin"]]));
  expect(host.toolOwner(id, "tool")).toBe("plugin");
  await host.deleteSession({ caller: ann, sessionId: id });
  expect(internals.toolOwners.has(id)).toBe(false);
}, 60_000);
