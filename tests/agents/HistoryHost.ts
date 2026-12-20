import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";


export type HistoryWorld = {
  readonly host: IHost;
  readonly agents: string;
  file(slug: string): string;
  reload(): void;
};

const hosts: IHost[] = [];
const dirs: string[] = [];

export async function openHistoryWorld(options: { readonly versions?: false } = {}): Promise<HistoryWorld> {
  const dir = mkdtempSync(join(tmpdir(), "host-history-"));
  dirs.push(dir);
  const agents = join(dir, "agents");
  mkdirSync(agents);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true, user: agents } },
    ] as never,
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    ...options,
  } as never);
  hosts.push(host);
  return {
    host,
    agents,
    file: (slug) => join(agents, `${slug}.agent.yaml`),
    reload: () => (host.kernel.root.get("agentsFiles" as never) as unknown as { refresh(): void }).refresh(),
  };
}

export async function closeHistoryWorlds(): Promise<void> {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
}

export const yamlOf = (slug: string, instructions = "Do it.", extra = ""): string => `version: 1\nagent: ${slug}\ndescription: Does a thing\ninstructions: ${instructions}\n${extra}`;

export async function versionsOf(host: IHost, key: string): Promise<readonly { readonly version: number; readonly source: string; readonly author: string | null; readonly restoredFrom: number | null; readonly renamedFrom: string | null }[]> {
  return (await host.listVersions({ kind: "agent", key })).items;
}

export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 4000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) {
      return value;
    }
    await Bun.sleep(40);
  }
}
