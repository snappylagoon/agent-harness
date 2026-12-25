import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

const dirs: string[] = [];
const hosts: IHost[] = [];
const SLOW_MS = 30_000;

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "current-env-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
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
});

describe("a hook that runs inside a unit receives that unit", () => {
  const outers = {
    withEnv: (host: IHost, work: Parameters<IHost["withEnv"]>[0]) => host.withEnv(work),
    withReadEnv: (host: IHost, work: Parameters<IHost["withEnv"]>[0]) => host.withReadEnv(work),
  };
  test.each(Object.keys(outers) as (keyof typeof outers)[])("inside %s: the same unit, no second lease", async (name) => {
    const host = await open();
    const seen = await outers[name](host, async (outer) => {
      await outer.uow.sessions.get("none");
      return await host.withCurrentEnv(async (inner) => inner.uow === outer.uow);
    });
    expect(seen).toBe(true);
  }, SLOW_MS);

  test("outside any unit: it opens its own and works", async () => {
    const host = await open();
    expect(await host.withCurrentEnv(async (env) => env.uow !== undefined)).toBe(true);
  }, SLOW_MS);
});
