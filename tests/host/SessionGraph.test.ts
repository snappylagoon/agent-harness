import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";

// The host's own agent (`agent: { model }`) runs the session graph of the session type: what `graph` switches on happens, and
// what it switches off does not. Here the title; the fake model's scripted reply is no title, so the first sentence names it.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-graph-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["Three days in Lisbon."], cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    loops: { recovery: false },
  } as never);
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

/** One turn of a new session (named by hand when `title` is given), waited for; the session as it ends. */
async function turn(host: IHost, title?: string) {
  const { session } = await host.createSession({ caller: ann, ...(title === undefined ? {} : { title }) });
  const started = await host.startTurn({ caller: ann, sessionId: session.id, message: "Plan my trip to Lisbon" });
  const stop = Date.now() + 20_000;
  while (Date.now() < stop) {
    if ((await host.getTurn({ caller: ann, sessionId: session.id, turnId: started.turn!.id })).turn.state === "final_answer") {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const ended = (await host.getTurn({ caller: ann, sessionId: session.id, turnId: started.turn!.id })).turn.state;
  if (ended !== "final_answer") {
    throw new Error(`STALE: the turn is ${ended}`);
  }
  return (await host.getSession({ caller: ann, sessionId: session.id })).session;
}

const setTitle = (host: IHost, enabled: boolean) =>
  host.withEnv((env) => updateSessionTypeSettings(env, { caller: ann, code: "chat", config: SessionConfigSchema.parse({ operations: { title: { enabled } } }) }));

describe("operations.title.enabled on the host's own agent", () => {
  test.each([
    ["on (the chat type's own default)", undefined, "Plan my trip to Lisbon"],
    ["off", false, null],
  ] as const)("%s: a session no one named", async (_name, enabled, expected) => {
    const host = await open();
    if (enabled !== undefined) {
      await setTitle(host, enabled);
    }
    expect((await turn(host)).title).toBe(expected);
  });

  test("a title a person set stays, whatever the setting", async () => {
    const host = await open();
    await setTitle(host, true);
    expect((await turn(host, "Mine")).title).toBe("Mine");
  });
});

describe("operations.memory.options.labels", () => {
  test.each([["off", true], ["existing", true], ["create", true], ["any", false]])("%s is accepted: %s", (value, ok) => {
    expect(SessionConfigSchema.safeParse({ operations: { memory: { options: { labels: { mode: value } } } } }).success).toBe(ok);
  });

  test("the host explains its default as create: the behaviour before the setting existed", async () => {
    const host = await open();
    expect((await host.explain("operations.memory.options.labels.mode")).value).toBe("create");
  });
});
