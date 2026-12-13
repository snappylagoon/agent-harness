import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newSession } from "@agent-harness/sessions/records";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(tenant?: string): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-sec-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    ...(tenant === undefined ? {} : { tenant }),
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

describe("host security", () => {
  test("searchMemory honours the caller's session id only for a session the caller may view", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
    await host.addMemory({ caller: ann, sessionId: session.id, kind: "preference", statement: "Ann keeps pelicans" });
    expect((await host.searchMemory({ caller: ann, text: "pelicans", sessionId: session.id })).hits.length).toBeGreaterThan(0);
    expect((await host.searchMemory({ caller: bob, text: "pelicans", sessionId: session.id })).hits).toEqual([]);
  });

  test("createSession binds the host's tenant", async () => {
    const host = await open("acme");
    expect((await host.createSession({ caller: ann })).session.tenant).toBe("acme");
  });

  test("a key already used by another caller is refused, not answered with that caller's session", async () => {
    const host = await open();
    const first = await host.createSession({ caller: ann, idempotencyKey: "evt-1" });
    expect((await host.createSession({ caller: ann, idempotencyKey: "evt-1" })).created).toBe(false);
    await expect(host.createSession({ caller: bob, idempotencyKey: "evt-1" })).rejects.toMatchObject({ code: "idempotency_key_taken" });
    expect(first.created).toBe(true);
  });

  test.each([
    ["the policy's tenant", "acme", "acme", true],
    ["another tenant", "acme", "other", false],
    ["no tenant bound", null, "other", true],
  ])("OwnerOnly bound to %s", (_name, bound, sessionTenant, viewable) => {
    const policy = new OwnerOnly(bound);
    const session = newSession({ agentRef: "a", tenant: sessionTenant, sessionType: "chat", ownerId: "ann" });
    expect(policy.canView(ann, session)).toBe(viewable);
    expect(policy.visibility(ann).tenant).toBe(bound);
  });
});

describe("the default access policy of a host that names a tenant", () => {
  test("never lets a session of another tenant be viewed", async () => {
    const host = await open("acme");
    const { session } = await host.createSession({ caller: ann });
    const other = await host.createSession({ caller: ann, tenant: "other" });
    const env = await host.env();
    expect([env.access.canView(ann, session), env.access.canView(ann, other.session)]).toEqual([true, false]);
  });
});
