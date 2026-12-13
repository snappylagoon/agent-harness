import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";

const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(hooks: HookDispatcher, options: HostOptions = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-setup-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db`, authToken: "SECRET-TOKEN" } },
    ] as never,
    tenant: "acme",
    hooks,
    ...options,
  });
  hosts.push(host);
  return host;
}

function watched(): { dispatcher: HookDispatcher; seen: HookPayload[] } {
  const seen: HookPayload[] = [];
  const dispatcher = new HookDispatcher();
  dispatcher.register({ id: "see_setup", event: HookEvent.Setup, handler: (payload) => void seen.push(payload) });
  return { dispatcher, seen };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("the setup hook event", () => {
  test("a host that is never started emits created once, with names only", async () => {
    const { dispatcher, seen } = watched();
    await open(dispatcher);
    await dispatcher.idle(null, 2000);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ phase: "created", tenant: "acme", session_id: null, turn_id: null, storage: "mikro-libsql", embedding: false, loops: [] });
    expect(seen[0]?.seams).toContain("storage");
    expect(JSON.stringify(seen[0])).not.toContain("SECRET-TOKEN");
  });

  test("start emits started once with the loops, and a second start emits nothing", async () => {
    const { dispatcher, seen } = watched();
    const host = await open(dispatcher);
    await host.start();
    await host.start();
    await dispatcher.idle(null, 2000);
    expect(seen.map((payload) => payload.phase)).toEqual(["created", "started"]);
    expect(seen[1]?.loops).toEqual(["recovery"]);
  });

  test("a hook that throws does not fail start", async () => {
    const dispatcher = new HookDispatcher();
    dispatcher.register({
      id: "boom",
      event: HookEvent.Setup,
      handler: () => {
        throw new Error("boom");
      },
    });
    const host = await open(dispatcher);
    await host.start();
    expect(host.describe().loops).toEqual(["recovery"]);
  });
});
