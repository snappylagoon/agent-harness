import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { Context } from "@agent-harness/kernel";
import type { SessionEnv } from "@agent-harness/sessions/services";

import { liveSessionEnv } from "../../packages/host/src/Env";
import type { EnvFixed } from "../../packages/host/src/Env";
import type { HostSeams } from "../../packages/host/src/HostSeams";
import { hostSeams } from "../../packages/host/src/SeamBindings";
import { isOperator as adminIsOperator } from "../../packages/host/src/methods/Admin";
import { isOperator, isTenantAdmin } from "../../packages/host/src/methods/Config";

const ann = AiCallerSchema.parse({ id: "ann" });

const accessOf = (configure: boolean): SessionEnv["access"] =>
  ({
    canConfigureTypes: () => configure,
    visibility: () => ({ everything: configure, tenant: configure ? null : "other" }),
  }) as unknown as SessionEnv["access"];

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
    const fixed = {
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
    } as unknown as EnvFixed;

    const env = liveSessionEnv(ctx, {} as never, fixed);
    expect(env.access).toBe(access);
    expect(env.files).toBe(files);
    expect(env.extractors).toBe(extractors);
    expect(env.screen).toBe(screen);
    expect(env.trace).toBe(trace);
    expect(env.searchEmbedding).toBe(embedding);
    expect(env.memory?.embedding).toBe(embedding);
  });
});
