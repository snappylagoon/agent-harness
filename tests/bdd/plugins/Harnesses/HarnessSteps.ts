import { expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness, parsePluginsYaml } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";
import type { HarnessRouter } from "@agent-harness/plugin-harnesses/Router";
import type { IHarnessLifecycle } from "@agent-harness/plugin-harnesses/Support";
import { AiAgent } from "@agent-harness/agent/Agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { HarnessProbe, bunSpawn } from "@agent-harness/harnesses";
import { FakePtyDriver, createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAiHarness } from "@agent-harness/agent/harness/index";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ScriptedGenerator, answer } from "../../../agent/EngineSupport";
import { StepRegistry } from "../../Gherkin";
import { removeWorkDir } from "../../RemoveWorkDir";

/** A feature says `<own>` for our own loop, whatever it is currently called. */
function named(text: string): string {
  return text.replaceAll("<own>", HARNESS_NAME);
}

const STUB = `${import.meta.dir}/StubCli.ts`.replaceAll("\\", "/");
const STUB_AGY = `${import.meta.dir}/StubAgy.ts`.replaceAll("\\", "/");
const STUB_GROK = `${import.meta.dir}/StubGrok.ts`.replaceAll("\\", "/");

/** What a request answered, or the error it ended in. */
type Outcome = { readonly text: string; readonly status: string; readonly code: string | null; readonly message: string | null } | { readonly error: Error };

/** The world: one kernel with harness plugins, the lifecycle events they announced, and the turns asked. */
export class HarnessWorld {
  kernel: IKernel | undefined;

  readonly events: string[] = [];

  /** The harness each named session was built with, kept to show it is unaffected by a swap. */
  readonly sessions = new Map<string, IAiHarness | null>();

  outcome: Outcome | undefined;

  /** The host's own variables a scenario set, put back at the end. */
  readonly restore: (() => void)[] = [];

  /** The sign in scenario: a host with terminals on a scripted pty, a probe over the stub login CLI, and the folder they use. */
  signIn: { readonly host: IHost; readonly driver: FakePtyDriver; readonly dir: string; readonly marker: string } | undefined;

  /** Who answers the harness's asks: yes, no, or nobody. */
  approver: "allow" | "deny" | "none" = "allow";

  get live(): IKernel {
    if (this.kernel === undefined) {
      throw new Error("no kernel booted yet");
    }
    return this.kernel;
  }

  get router(): HarnessRouter {
    return this.live.root.harnessRouter;
  }

  async dispose(): Promise<void> {
    for (const undo of this.restore.splice(0)) {
      undo();
    }
    await this.kernel?.dispose();
    await this.signIn?.host.dispose();
    if (this.signIn !== undefined) {
      await removeWorkDir(this.signIn.dir);
    }
  }
}

export const harnessSteps = new StepRegistry<HarnessWorld>();

const PLUGINS = `${import.meta.dir}/../../../../packages`.replaceAll("\\", "/");

/** `$STUB_GROK` and `$STUB_AGY` are the stub ACP agents, `$STUB` the stub CLI; `./packages/` is the packages folder, absolute (a module is imported from a path). */
function withStub(yaml: string): string {
  return yaml.replaceAll("$STUB_AGY", STUB_AGY).replaceAll("$STUB_GROK", STUB_GROK).replaceAll("$STUB", STUB).replaceAll("./packages/", `${PLUGINS}/`);
}

async function boot(world: HarnessWorld, yaml: string): Promise<void> {
  world.kernel = await bootHarness({ plugins: [] });
  const root = world.live.root;
  root.on("harness/built", (event: IHarnessLifecycle) => void world.events.push(`built ${event.id}`));
  root.on("harness/released", (event: IHarnessLifecycle) => void world.events.push(`released ${event.id}`));
  for (const row of parsePluginsYaml(withStub(yaml)).plugins) {
    await world.live.mount(row);
  }
}

/** A turn on an agent whose model says "own says hi" (what our own graph answers), over the harness from the router. */
async function ask(world: HarnessWorld, id: string, harness?: IAiHarness | null, cancelOnSpeech = false, resume?: string): Promise<void> {
  try {
    const chosen = harness === undefined ? await world.router.harnessFor(named(id), { cwd: process.cwd(), ...(resume === undefined ? {} : { resume }) }) : harness;
    const agent = new AiAgent("worker", {
      model: "test:m",
      client: new ScriptedGenerator(answer("own says hi")),
      harness: chosen,
      instructions: "Be brief.",
      approver: world.approver === "none" ? null : async () => world.approver === "allow",
    } as never);
    const run = agent.request("hello", { caller: { id: "bdd-person", name: null, kind: "user" } });
    if (cancelOnSpeech) {
      const stop = (): void => void run.cancel("the person stopped it");
      run.onEvent((event) => {
        if (String((event as { kind?: unknown }).kind).includes("delta")) {
          stop();
        }
      });
      setTimeout(stop, 20_000).unref();
    }
    const response = await run;
    world.outcome = { text: aiAgentResponseOutputText(response) ?? "", status: String(response.status), code: response.error?.code ?? null, message: response.error?.message ?? null };
  } catch (error) {
    world.outcome = { error: error instanceof Error ? error : new Error(String(error)) };
  }
}

harnessSteps.step("the host environment has {string} set to {string}", (world: HarnessWorld, name: string, value: string) => {
  const before = process.env[name];
  process.env[name] = value;
  world.restore.push(() => {
    if (before === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = before;
    }
  });
});

harnessSteps.step("a kernel booted from this plugins file:", async (world: HarnessWorld, yaml: string) => {
  await boot(world, yaml);
});

harnessSteps.step("the plugins file becomes:", async (world: HarnessWorld, yaml: string) => {
  await world.live.sync(parsePluginsYaml(withStub(yaml)).plugins);
});

harnessSteps.step("the plugin {string} is {string}", (world: HarnessWorld, id: string, status: string) => {
  const found = world.live.snapshot().plugins.find((plugin) => plugin.id === id);
  expect(found?.status).toBe(status as never);
});

harnessSteps.step("the plugin {string} is {string} with an error mentioning {string}", (world: HarnessWorld, id: string, status: string, text: string) => {
  const found = world.live.snapshot().plugins.find((plugin) => plugin.id === id);
  expect(found?.status).toBe(status as never);
  expect(found?.error ?? "").toContain(text);
});

harnessSteps.step("the harnesses registry lists {string}", (world: HarnessWorld, list: string) => {
  expect(world.live.root.harnesses.ids().sort()).toEqual(named(list).split(",").map((id) => id.trim()).sort());
});

harnessSteps.step("the harness {string} says it has approvals {string} and needs {string}", (world: HarnessWorld, id: string, approvals: string, needs: string) => {
  const capabilities = world.live.root.harnesses.require(named(id)).capabilities as { approvals: string; needs: string[] };
  expect(capabilities.approvals).toBe(approvals);
  expect([...capabilities.needs].sort()).toEqual(needs === "nothing" ? [] : needs.split(",").map((need) => need.trim()).sort());
});

harnessSteps.step("the harness {string} says it has a graph", (world: HarnessWorld, id: string) => {
  expect((world.live.root.harnesses.require(named(id)).capabilities as { graph: boolean }).graph).toBe(true);
});

harnessSteps.step("the router builds a harness named {string} for {string}", async (world: HarnessWorld, name: string, id: string) => {
  const harness = await world.router.harnessFor(named(id), { cwd: process.cwd() });
  expect(harness?.name).toBe(name);
});

harnessSteps.step("I ask through the router for {string}", async (world: HarnessWorld, id: string) => {
  await ask(world, named(id));
});

harnessSteps.step("I ask through the router for {string} resuming the session {string}", async (world: HarnessWorld, id: string, session: string) => {
  await ask(world, named(id), undefined, false, session);
});

harnessSteps.step("I open the session {string} on {string}", async (world: HarnessWorld, session: string, id: string) => {
  world.sessions.set(session, await world.router.harnessFor(named(id), { cwd: process.cwd() }));
});

harnessSteps.step("I ask on the session {string}", async (world: HarnessWorld, session: string) => {
  if (!world.sessions.has(session)) {
    throw new Error(`no session "${session}"`);
  }
  await ask(world, session, world.sessions.get(session) ?? null);
});

harnessSteps.step("the answer is {string}", (world: HarnessWorld, text: string) => {
  const outcome = world.outcome;
  if (outcome === undefined || "error" in outcome) {
    throw new Error(`no answer: ${outcome === undefined ? "nothing was asked" : outcome.error.message}`);
  }
  expect(outcome.text).toBe(text);
});

harnessSteps.step("routing fails saying {string}", (world: HarnessWorld, text: string) => {
  const outcome = world.outcome;
  if (outcome === undefined || !("error" in outcome)) {
    throw new Error("expected routing to fail");
  }
  // the error class lives in a package module the bundle leaves external, so it is the host's own class: instanceof holds
  expect(outcome.error).toBeInstanceOf(HarnessRouteError);
  expect(outcome.error.name).toBe("HarnessRouteError");
  expect(outcome.error.message).toContain(named(text));
});

harnessSteps.step("the plugin {string} is unmounted", async (world: HarnessWorld, id: string) => {
  await world.live.unmount(id);
});

harnessSteps.step("the lifecycle events are {string}", (world: HarnessWorld, list: string) => {
  expect(world.events.join(", ")).toBe(list);
});

harnessSteps.step("the old registry sees {string}", (world: HarnessWorld, list: string) => {
  expect(world.router.legacyRegistry().names().sort()).toEqual(named(list).split(",").map((id) => id.trim()).sort());
});

harnessSteps.step("the old registry builds {string} as {string}", (world: HarnessWorld, id: string, name: string) => {
  const built = world.router.legacyRegistry().build(named(id), { cwd: process.cwd() });
  expect(built?.name ?? "null").toBe(name);
});

harnessSteps.step("the registry id {string} is owned by the plugin {string}", (world: HarnessWorld, id: string, owner: string) => {
  expect(world.live.root.harnesses.list().find((row) => row.id === id)?.owner).toBe(owner);
});

// Sign in (docs/HARNESSES.md, "Sign in"): a host with terminals over a scripted pty and a probe over a stub CLI that is signed out until it ran `login`.

const STUB_LOGIN = `${import.meta.dir}/StubLogin.ts`.replaceAll("\\", "/");
const ANN: AiCaller = AiCallerSchema.parse({ id: "ann" });

class Operators extends OwnerOnly {
  override canConfigureTypes(caller: AiCaller): boolean {
    return caller.id === "ann";
  }
}

function signInOf(world: HarnessWorld): NonNullable<HarnessWorld["signIn"]> {
  if (world.signIn === undefined) {
    throw new Error("no sign in host yet");
  }
  return world.signIn;
}

/** Runs the stub CLI with the marker as its first argument, through the probe's own spawn (a minimal env, no window). */
const stubSpawn = (marker: string) => (argv: readonly string[], options: Parameters<typeof bunSpawn>[1]) => bunSpawn(["bun", STUB_LOGIN, marker, ...argv.slice(1)], options);

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let waited = 0; waited < 5000; waited += 25) {
    if (await check()) {
      return;
    }
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`STALE: ${what} did not happen in 5 seconds`);
}

harnessSteps.step("a host with terminals and a stub codex that is signed out", async (world: HarnessWorld) => {
  const dir = mkdtempSync(join(tmpdir(), "bdd-signin-"));
  const slash = dir.replaceAll("\\", "/");
  const marker = `${slash}/signed-in`;
  const driver = new FakePtyDriver();
  const probe = new HarnessProbe({ resolve: (descriptor) => descriptor.executable, spawn: stubSpawn(marker) });
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/signin.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"], cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    files: { kind: "local", directory: `${slash}/files` },
    trace: { directory: `${slash}/trace`, flushSeconds: 0 },
    polling: { heartbeatSeconds: 0 },
    loops: { recovery: false, embedding: false, files: false },
    workspaces: `${slash}/ws`,
    access: new Operators(),
    harnesses: { probe },
    terminals: { enabled: true, driver, registry: { coalesceMs: 1, env: () => ({ PATH: "/bin" }) }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } },
  });
  world.signIn = { host, driver, dir, marker };
});

async function stateOf(world: HarnessWorld, id: string): Promise<string | undefined> {
  const rows = (await signInOf(world).host.harnessesStatus({ caller: ANN, harnessId: id as never })).harnesses;
  return rows[0]?.state;
}

harnessSteps.step("the host reports the harness {string} as {string}", async (world: HarnessWorld, id: string, state: string) => {
  await until(async () => (await stateOf(world, id)) === state, `${id} to be ${state}`);
});

harnessSteps.step("I sign in to the harness {string}", async (world: HarnessWorld, id: string) => {
  await signInOf(world).host.harnessesSignIn({ caller: ANN, harnessId: id as never });
});

harnessSteps.step("the sign in terminal typed {string}", (world: HarnessWorld, line: string) => {
  expect(signInOf(world).driver.last.typed).toBe(`${line}\r`);
});

harnessSteps.step("the stub login runs and its terminal ends", async (world: HarnessWorld) => {
  const { driver, marker } = signInOf(world);
  // the same login the typed line runs: the stub writes the marker that its status check reads
  const ran = Bun.spawn(["bun", STUB_LOGIN, marker, "login"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
  expect(await ran.exited).toBe(0);
  driver.last.end(0);
});

harnessSteps.step("the bus holds one availability event of {string} from {string} to {string}", async (world: HarnessWorld, id: string, from: string, to: string) => {
  const { host } = signInOf(world);
  const hasEvent = async (): Promise<boolean> => (await changes(host, id)).some(([previous, state]) => previous === from && state === to);
  await until(hasEvent, `the event ${from} to ${to}`);
  expect((await changes(host, id)).filter(([previous, state]) => previous === from && state === to)).toHaveLength(1);
});

async function changes(host: IHost, id: string): Promise<[unknown, unknown][]> {
  const page = await (await host.bus()).read([EventType.HarnessAvailabilityChanged], 0, 100);
  return page.events.filter((entry) => entry.data["harness_id"] === id).map((entry) => [entry.data["previous_state"], entry.data["state"]]);
}

harnessSteps.step("the approver says {string}", (world: HarnessWorld, who: string) => {
  world.approver = who as HarnessWorld["approver"];
});

harnessSteps.step("I ask through the router for {string} and cancel it once it speaks", async (world: HarnessWorld, id: string) => {
  await ask(world, named(id), undefined, true);
});

harnessSteps.step("the turn ends {string} saying {string}", (world: HarnessWorld, status: string, text: string) => {
  const outcome = world.outcome;
  if (outcome === undefined || "error" in outcome) {
    throw new Error(`no turn ended: ${outcome === undefined ? "nothing was asked" : outcome.error.message}`);
  }
  const got = `${outcome.status} ${outcome.text}`.trim();
  if (got !== `${status} ${text}`.trim()) {
    throw new Error(`expected "${status} ${text}", got "${got}" (${outcome.message ?? "no error"})`);
  }
});

harnessSteps.step("the turn fails with the code {string}", (world: HarnessWorld, code: string) => {
  const outcome = world.outcome;
  if (outcome === undefined || "error" in outcome) {
    throw new Error("expected a failed turn, not a thrown error");
  }
  expect(outcome.status).toBe("failed");
  expect(outcome.code).toBe(code);
});
