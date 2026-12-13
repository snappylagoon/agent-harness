import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";

// The host's lifecycle is a phase union (HostPhase.ts): dispose is idempotent and shared, and work after it is refused with `host_disposed`.

const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: HostOptions = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "hostdisp-"));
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
    loops: { recovery: false, embedding: false, files: false },
    ...options,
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
      // a file the OS still holds is a temp file: left for it
    }
  }
});

const refused = async (work: () => unknown): Promise<unknown> => {
  try {
    await work();
    return null;
  } catch (error) {
    return error;
  }
};

describe("dispose", () => {
  test("concurrent calls get the same promise, and none finishes before the disposal does", async () => {
    const host = await open();
    await host.start();
    const first = host.dispose();
    const second = host.dispose();
    expect(second).toBe(first);
    await first;
    expect(host.dispose()).toBe(first);
  });

  test("a second call made after the first finished resolves and does nothing", async () => {
    const host = await open();
    await host.dispose();
    await host.dispose();
  });
});

describe("work after dispose is refused with host_disposed", () => {
  test.each([
    ["start", (host: IHost) => host.start()],
    ["env", (host: IHost) => host.env()],
    ["withEnv", (host: IHost) => host.withEnv(async () => 1)],
    ["changes", (host: IHost) => host.changes()],
    ["bus", (host: IHost) => host.bus()],
  ] as [string, (host: IHost) => unknown][])("%s", async (_name, call) => {
    const host = await open();
    await host.dispose();
    expect(await refused(() => call(host))).toMatchObject({ code: "host_disposed" });
  });
});

describe("the changes view", () => {
  test("closing the host ends an open iterator", async () => {
    const host = await open();
    const iterator = host.changes()[Symbol.asyncIterator]();
    const next = iterator.next();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await host.dispose();
    expect(await next).toMatchObject({ done: true });
  });
});
