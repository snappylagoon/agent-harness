import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { join } from "node:path";

import { startApiServer } from "@agent-harness/api";
import { createHost } from "@agent-harness/host";

// A server that cannot listen (the port is taken) does not leave the host it started running.

const dirs: string[] = [];
const blockers: Server[] = [];

/** A listener that holds a port exclusively (a second `Bun.serve` on a Bun-held port can succeed on Windows). */
async function holdPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  blockers.push(server);
  return (server.address() as { port: number }).port;
}

afterEach(() => {
  for (const blocker of blockers.splice(0)) {
    blocker.close();
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

async function newHost() {
  const dir = mkdtempSync(join(tmpdir(), "listen-"));
  dirs.push(dir);
  return await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/api.db` } },
    ] as never,
    loops: { recovery: false, embedding: false, files: false },
  });
}

test("a port conflict rejects startApiServer and disposes the host it owns", async () => {
  const port = await holdPort();
  const host = await newHost();
  const error = await startApiServer({ host, hostname: "127.0.0.1", port }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  // the host is disposed: its doors refuse with a code
  expect(await host.withEnv(async () => 1).catch((caught: { code?: string }) => caught.code)).toBe("host_disposed");
});

test("a port conflict leaves a host the caller owns alone", async () => {
  const port = await holdPort();
  const host = await newHost();
  await startApiServer({ host, ownHost: false, hostname: "127.0.0.1", port }).catch(() => undefined);
  expect(await host.withEnv(async () => 1)).toBe(1);
  await host.dispose();
});
