import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiCaller } from "@agent-harness/core/Caller";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly, createVisibility } from "@agent-harness/sessions/Access";
import type { Visibility } from "@agent-harness/sessions/Access";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";

// The label registry on a host: seeded at start, administered by a tenant administrator, and what a turn's extraction does with it
// (the registry goes to the operation as its own argument, and what the model proposes is kept or dropped by the mode).

const ann = AiCallerSchema.parse({ id: "ann" });
const root = AiCallerSchema.parse({ id: "root" });

class WithAdmin extends OwnerOnly {
  override visibility(caller: AiCaller): Visibility {
    return caller.id === "root" ? createVisibility({ everything: true, tenant: "default" }) : super.visibility(caller);
  }

  // the default policy lets every caller configure types: here only the administrator does
  override canConfigureTypes(caller: AiCaller): boolean {
    return caller.id === "root";
  }
}

const FACTS = JSON.stringify({ facts: [{ kind: "fact", text: "Ann flies to Lisbon", from_messages: ["$MESSAGE_ID"], tags: ["travel", "invented"] }] });

const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-labels-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["Three days in Lisbon.", FACTS], cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    access: new WithAdmin(),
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

const names = async (host: IHost) => (await host.listMemoryLabels({ caller: ann })).items.map((label) => label.name);

describe("the registry on a host", () => {
  test("the system labels are there from the start, flagged, and a plain caller may list them", async () => {
    const host = await open();
    const items = (await host.listMemoryLabels({ caller: ann })).items;
    expect(items.map((label) => [label.name, label.system, label.purpose])).toEqual([
      ["decision", true, "category"],
      ["fact", true, "category"],
      ["preference", true, "category"],
      ["procedure", true, "category"],
    ]);
  });

  test("only a tenant administrator adds, edits and removes a label", async () => {
    const host = await open();
    await expect(host.createMemoryLabel({ caller: ann, name: "travel" })).rejects.toMatchObject({ code: "memory_admin_forbidden" });
    const { label } = await host.createMemoryLabel({ caller: root, name: "Travel", description: "trips" });
    expect(label).toMatchObject({ name: "travel", origin: "user", system: false, usage: 0 });
    expect((await host.updateMemoryLabel({ caller: root, labelId: label.id, description: "journeys" })).label.description).toBe("journeys");
    await host.deleteMemoryLabel({ caller: root, labelId: label.id });
    expect(await names(host)).not.toContain("travel");
  });
});

describe("what a turn's extraction does with the registry", () => {
  async function extracted(mode: "off" | "existing" | "create") {
    const host = await open();
    await host.createMemoryLabel({ caller: root, name: "travel" });
    await host.withEnv((env) =>
      updateSessionTypeSettings(env, {
        caller: root,
        code: "chat",
        config: SessionConfigSchema.parse({ operations: { title: { enabled: false }, memory: { enabled: true, options: { labels: { mode } } } } }),
      }),
    );
    const { session } = await host.createSession({ caller: ann });
    const started = await host.startTurn({ caller: ann, sessionId: session.id, message: "Plan my trip to Lisbon" });
    const stop = Date.now() + 20_000;
    let state = "";
    while (Date.now() < stop && state !== "final_answer") {
      state = (await host.getTurn({ caller: ann, sessionId: session.id, turnId: started.turn!.id })).turn.state;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (state !== "final_answer") {
      throw new Error(`STALE: the turn is ${state}`);
    }
    const facts = (await host.listMemory({ caller: ann, sessionId: session.id })).items;
    const turn = await host.withEnv((env) => env.uow.turns.get(started.turn!.id));
    return { host, tags: facts.map((fact) => [...fact.tags]), snapshot: JSON.stringify(turn?.snapshot ?? {}) };
  }

  test.each([
    ["off", []],
    ["existing", ["travel"]],
    ["create", ["invented", "travel"]],
  ] as const)("%s keeps the tags %p", async (mode, expected) => {
    const made = await extracted(mode);
    expect(made.tags).toEqual([[...expected]]);
  });

  test("the model's new label joins the registry as the model's, only in create", async () => {
    const made = await extracted("create");
    expect((await made.host.listMemoryLabels({ caller: ann })).items.find((label) => label.name === "invented")).toMatchObject({ origin: "model", purpose: "tag" });
  });

  test("the registry is handed to the extraction as its own argument, and the turn records it", async () => {
    const made = await extracted("existing");
    expect(made.snapshot).toContain('"labels":{"mode":"existing"');
    expect(made.snapshot).toContain('"name":"travel"');
  });
});
