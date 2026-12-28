import { describe, expect, test } from "bun:test";

import { AgentRole } from "@agent-harness/core";

import { boundAgentOverlay } from "../../packages/host/src/BoundAgent";
import { scrubbedResult } from "../../packages/host/src/BuiltinHooks";
import { hostCouncil } from "../../packages/host/src/CouncilBindings";
import type { HostCouncil } from "../../packages/host/src/HostCouncil";
import type { HostSecrets } from "../../packages/host/src/HostSecrets";
import { resolvePersonality } from "../../packages/host/src/Personalities";
import { secretsToolRedactor } from "../../packages/host/src/ToolScreen";
import { webhookSecretPort } from "../../packages/host/src/methods/Webhooks";

const quietSecrets = (over: Partial<HostSecrets> = {}): HostSecrets => ({
  store: () => null,
  redactor: () => null,
  scrub: (text) => ({ text, found: {} }),
  countFound: () => 0,
  setTenantSecret: async () => {},
  deleteTenantSecret: async () => {},
  ...over,
});

describe("host capability contracts", () => {
  test("bound overlay asks the injected Council contract about the conversation", async () => {
    const asked: unknown[] = [];
    const council: HostCouncil = {
      ...hostCouncil,
      isConversation: (session) => {
        asked.push(session);
        return true;
      },
    };
    const root = { skills: { get: () => undefined }, tools: { ids: () => [] }, get: () => undefined } as unknown as Parameters<typeof boundAgentOverlay>[0];
    const overlay = boundAgentOverlay(root, council);
    const options = {
      personalityResolved: false,
      binding: {
        role: AgentRole.Primary,
        agentId: "builder",
        agentRevision: "revision",
        definitionSnapshot: { definition: {}, instructions: "Builder instruction." },
      },
    } as unknown as Parameters<typeof overlay>[1];
    const session = { id: "s1", ownerId: "ann", sessionType: "chat", labels: {} };
    const result = await overlay(session as never, options);
    expect(result?.instructions ?? null).toBe("Builder instruction.");
    expect(asked).toEqual([session]);
  });

  test("personality resolution reads the injected personality store", async () => {
    const calls: string[] = [];
    const row = { id: "custom", version: 4, data: { name: "Stored", text: "Stored text" } };
    const root = {
      get: (name: string) =>
        name === "data"
          ? {
              find: (plugin: string, collection: string) => {
                calls.push(`find:${plugin}:${collection}`);
                return { get: async (id: string) => { calls.push(`get:${id}`); return row; } };
              },
            }
          : undefined,
    } as unknown as Parameters<typeof resolvePersonality>[0];
    const council: HostCouncil = {
      ...hostCouncil,
      personalities: {
        id: "injected-personalities",
        collection: { Prompts: "injected-prompts", Assignments: "injected-assignments" },
        seeds: [],
        promptOf: (data) => {
          const record = data as Record<string, unknown>;
          return { name: `parsed:${String(record["name"])}`, text: `parsed:${String(record["text"])}` };
        },
        selected: (explicit, assignment, definition) => {
          calls.push(`selected:${String(explicit)}:${String(assignment)}:${String(definition)}`);
          return "custom";
        },
      },
    };
    const personality = await resolvePersonality(root, council, "ann", undefined, undefined, "explicit-name");
    expect(personality).toEqual({ id: "custom", version: 4, name: "parsed:Stored", text: "parsed:Stored text" });
    expect(calls).toContain("find:injected-personalities:injected-prompts");
    expect(calls.some((line) => line.startsWith("selected:explicit-name:"))).toBe(true);
  });

  test("webhook secret writes use the injected secrets commands on the opened unit", async () => {
    const calls: { readonly op: string; readonly env?: unknown; readonly input?: Record<string, unknown>; readonly overrides?: unknown }[] = [];
    let failDelete = false;
    const env = { kind: "unit-env" } as const;
    const secrets: HostSecrets = quietSecrets({
      setTenantSecret: async (givenEnv, input) => {
        calls.push({ op: "set", env: givenEnv, input: { ...input } });
      },
      deleteTenantSecret: async (givenEnv, input) => {
        if (failDelete) throw new Error("gone");
        calls.push({ op: "delete", env: givenEnv, input: { ...input } });
      },
    });
    const host = {
      tenant: "tenant-a",
      secrets,
      withEnv: async (work: (given: unknown) => unknown, overrides?: unknown) => {
        calls.push({ op: "withEnv", overrides });
        return await work(env);
      },
    } as unknown as Parameters<typeof webhookSecretPort>[0];
    const masterKey = async () => "master-key";
    const port = webhookSecretPort(host, masterKey);
    const ref = await port.set("hook-name", "hook-value");
    await port.delete(ref);
    const set = calls.find((one) => one.op === "set")!;
    expect(set.env).toBe(env);
    expect(set.input).toMatchObject({ actor: { id: "host", kind: "service" }, name: "hook-name", value: "hook-value", tenant: "tenant-a" });
    expect((set.input?.["masterKey"] as unknown) === masterKey).toBe(true);
    const deleted = calls.find((one) => one.op === "delete")!;
    expect(deleted.env).toBe(env);
    expect(deleted.input).toMatchObject({ actor: { id: "host", kind: "service" }, name: "hook-name", tenant: "tenant-a" });
    expect(calls.filter((one) => one.op === "withEnv").length).toBeGreaterThanOrEqual(2);

    failDelete = true;
    await expect(port.delete(ref)).resolves.toBeUndefined();
  });

  test("tool redaction and hook scrubbing use the injected secrets capability", async () => {
    const secrets = quietSecrets({
      redactor: () => ({ scrub: (text: string) => text.replaceAll("TOKEN", "[secret:x]") }) as never,
      scrub: (text) => ({ text: `clean:${text}`, found: { named_value: 2 } }),
      countFound: () => 2,
    });
    const redact = secretsToolRedactor({} as never, secrets);
    expect(await redact.redact("a TOKEN")).toEqual({ text: "a [secret:x]", findings: { secret: 1 } });
    expect(scrubbedResult("TOKEN", secrets)).toEqual({
      text: "clean:TOKEN",
      reason: "2 look-alike secrets scrubbed: named_value",
    });
  });
});
