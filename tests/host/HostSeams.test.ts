import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { Context } from "@agent-harness/kernel";
import type { SessionEnv } from "@agent-harness/sessions/services";

import { liveSessionEnv } from "../../packages/host/src/Env";
import type { EnvFixed } from "../../packages/host/src/Env";
import type { HostSeams } from "../../packages/host/src/HostSeams";
import type { HostSecrets } from "../../packages/host/src/HostSecrets";
import type { HostAgentRuntime } from "../../packages/host/src/HostAgentRuntime";
import { hostAgentRuntime } from "../../packages/host/src/AgentRuntimeBindings";
import { hostSeams } from "../../packages/host/src/SeamBindings";
import { isOperator as adminIsOperator } from "../../packages/host/src/methods/Admin";
import { isOperator, isTenantAdmin } from "../../packages/host/src/methods/Config";

const ann = AiCallerSchema.parse({ id: "ann" });

const accessOf = (configure: boolean): SessionEnv["access"] =>
  ({
    canConfigureTypes: () => configure,
    visibility: () => ({ everything: configure, tenant: configure ? null : "other" }),
  }) as unknown as SessionEnv["access"];

const quietSecrets = (): HostSecrets => ({
  store: () => null,
  redactor: () => null,
  scrub: (text) => ({ text, found: {} }),
  countFound: () => 0,
  setTenantSecret: async () => {},
  deleteTenantSecret: async () => {},
});

const fixedWith = (seams: HostSeams, secrets: HostSecrets, agentRuntime: HostAgentRuntime = hostAgentRuntime): EnvFixed =>
  ({
    worker: "test-worker",
    agents: null,
    cancelPollSeconds: 1,
    heartbeatSeconds: 1,
    feed: null,
    wakeups: null,
    onRequestExpired: null,
    onQueueEvent: null,
    onTurnPending: null,
    commands: null,
    hooks: null,
    searchTimeoutSeconds: null,
    client: null,
    openAssignmentUnit: () => {
      throw new Error("unused in this test");
    },
    openUnitNow: () => null,
    seams,
    secrets,
    agentRuntime,
  }) as unknown as EnvFixed;

const seamStub = (over: Partial<HostSeams> = {}): HostSeams => ({
  access: () => accessOf(true),
  embedding: () => () => null,
  extractors: () => null,
  files: () => null,
  screen: () => null,
  trace: () => null,
  ...over,
});

describe("host seam contract", () => {
  test("host methods use the injected access seam, not a kernel service", () => {
    const root = { get: () => undefined } as unknown as Context;
    expect(isOperator({ kernel: { root }, seams: { access: () => accessOf(true) } } as never, ann)).toBe(true);
    expect(isOperator({ kernel: { root }, seams: { access: () => accessOf(false) } } as never, ann)).toBe(false);
    expect(adminIsOperator({ kernel: { root }, seams: { access: () => accessOf(true) } } as never, ann)).toBe(true);
    expect(isTenantAdmin({ kernel: { root }, tenant: "tenant-a", seams: { access: () => accessOf(true) } } as never, ann, "tenant-a")).toBe(true);
    expect(isTenantAdmin({ kernel: { root }, tenant: "tenant-a", seams: { access: () => accessOf(false) } } as never, ann, "tenant-a")).toBe(false);
  });

  test("the seam composition reads the mounted seam on every call", () => {
    const mounted = new Map<string, unknown>();
    const ctx = { get: (name: string) => mounted.get(name) } as unknown as Context;

    const embedding = hostSeams.embedding(ctx);
    expect(embedding()).toBeNull();
    mounted.set("embedding", { embedding: { model: "first" } });
    expect(embedding()?.model).toBe("first");
    mounted.set("embedding", { embedding: { model: "second" } });
    expect(embedding()?.model).toBe("second");

    expect(hostSeams.files(ctx)).toBeNull();
    const firstStore = { kind: "first" };
    mounted.set("files", { store: firstStore });
    expect(hostSeams.files(ctx)).toBe(firstStore as never);
    const secondStore = { kind: "second" };
    mounted.set("files", { store: secondStore });
    expect(hostSeams.files(ctx)).toBe(secondStore as never);

    // No mounted access seam: the host's owner-only fallback applies.
    expect(hostSeams.access(ctx).canConfigureTypes?.(ann)).toBe(true);
    mounted.set("access", { policy: accessOf(false) });
    expect(hostSeams.access(ctx).canConfigureTypes?.(ann)).toBe(false);
    mounted.set("access", { policy: accessOf(true) });
    expect(hostSeams.access(ctx).canConfigureTypes?.(ann)).toBe(true);
  });

  test("the session environment takes its seams from the injected contract", () => {
    const access = accessOf(true);
    const files = { kind: "memory" } as unknown as SessionEnv["files"];
    const extractors = { marker: "extractors" } as unknown as SessionEnv["extractors"];
    const screen = (text: string): string => `screen:${text}`;
    const trace = { store: {} } as unknown as SessionEnv["trace"];
    const embedding = { model: "seam-model", dimensions: 8 } as unknown as NonNullable<SessionEnv["searchEmbedding"]>;
    const seams: HostSeams = {
      access: () => access,
      embedding: () => () => embedding,
      extractors: () => extractors,
      files: () => files,
      screen: () => screen,
      trace: () => trace,
    };
    const ctx = { get: () => undefined } as unknown as Context;
    const env = liveSessionEnv(ctx, {} as never, fixedWith(seams, quietSecrets()));
    expect(env.access).toBe(access);
    expect(env.files).toBe(files);
    expect(env.extractors).toBe(extractors);
    expect(env.screen).toBe(screen);
    expect(env.trace).toBe(trace);
    expect(env.searchEmbedding).toBe(embedding);
    expect(env.memory?.embedding).toBe(embedding);
  });

  test("the session environment takes its prompt source from the injected agent runtime", () => {
    const promptSource = { get: () => null } as never;
    const agentRuntime: HostAgentRuntime = { ...hostAgentRuntime, promptSource: () => promptSource };
    const env = liveSessionEnv({ get: () => undefined } as unknown as Context, {} as never, fixedWith(seamStub(), quietSecrets(), agentRuntime));
    expect(env.prompts).toBe(promptSource);
  });

  test("the session environment takes its secrets capability from the injected contract", () => {
    const store = { kind: "injected-store" } as unknown as NonNullable<SessionEnv["secrets"]>;
    const redactor = { scrub: (text: string) => text.replaceAll("SECRET", "[masked]") } as unknown as NonNullable<SessionEnv["redactor"]>;
    const trace = { store: {} } as unknown as SessionEnv["trace"];
    const secrets: HostSecrets = {
      store: () => store,
      redactor: () => redactor,
      scrub: (text) => ({ text: `scrub(${text})`, found: { named_value: 1 } }),
      countFound: () => 1,
      setTenantSecret: async () => {},
      deleteTenantSecret: async () => {},
    };
    const ctx = { get: () => undefined } as unknown as Context;
    const env = liveSessionEnv(ctx, {} as never, fixedWith(seamStub({ screen: () => (text) => `screen:${text}`, trace: () => trace }), secrets));

    expect(env.secrets).toBe(store);
    expect(env.redactor).toBe(redactor);
    expect(env.scrubText?.("a SECRET b")).toBe("scrub(a [masked] b)");
    expect(env.screen?.("SECRET")).toBe("screen:[masked]");
    expect(env.trace?.redact?.("SECRET")).toBe("[masked]");
  });
});
