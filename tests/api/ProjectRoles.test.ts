import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";
import type { StreamItem } from "@agent-harness/api/Streams";
import { ProjectRole } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { Bus } from "@agent-harness/event-bus";

import { ANN, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// `sessions.watch` admits a subscriber per event through `canViewSession`: a project's viewer is told of its bound session, a non-member is not.

const VERA = AiCallerSchema.parse({ id: "vera" });
const OUT = AiCallerSchema.parse({ id: "out" });

let running: Running;
beforeAll(async () => {
  running = await startServer({ projectRoles: true });
}, 60_000);
afterAll(cleanup);

/** The `sessions.watch` items `who` gets from `after` until `ms` pass (a test never waits for ever). */
async function watched(who: typeof ANN, after: number, ms = 1500): Promise<StreamItem[]> {
  const abort = new AbortController();
  const context = { host: running.host, caller: { caller: who, tenant: "default", scopes: ["*"] }, signal: abort.signal } as unknown as CallContext;
  const items = HOST_STREAMS["sessions.watch"]!(context, { after: String(after) });
  const got: StreamItem[] = [];
  const timer = setTimeout(() => abort.abort(), ms);
  try {
    for (;;) {
      const next = await items.next();
      if (next.done === true) break;
      got.push(next.value);
    }
  } finally {
    clearTimeout(timer);
    await items.return(undefined);
  }
  return got;
}

const bus = async (): Promise<Bus> => await running.host.bus();
const told = (items: StreamItem[], id: string, change: string): boolean => items.some((item) => (item.event as any).change === change && (item.event as any).session.id === id);

describe("sessions.watch of a session bound to a project", () => {
  test.each([
    ["a project viewer", VERA, true],
    ["a non-member", OUT, false],
  ] as const)("%s is told of its change and of its deletion: %p", async (_name, who, expected) => {
    const projectId = (await running.host.createProject({ caller: ANN, name: "Watched" })).project.id;
    await running.host.addProjectPerson({ caller: ANN, projectId, person: VERA.id, role: ProjectRole.Viewer });
    const sessionId = (await running.host.createSession({ caller: ANN, project: projectId })).session.id;
    const head = await (await bus()).head();
    await running.host.updateSession({ caller: ANN, sessionId, title: "renamed" });
    const updated = told(await watched(who, head), sessionId, "updated");
    await running.host.deleteSession({ caller: ANN, sessionId });
    const deleted = told(await watched(who, head), sessionId, "deleted");
    expect([updated, deleted]).toEqual([expected, expected]);
  });
});
