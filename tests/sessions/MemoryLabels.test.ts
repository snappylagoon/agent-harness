import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SYSTEM_MEMORY_LABELS, SessionConfigSchema, memoryLabelsMode } from "@agent-harness/sessions/records/index";
import type { SessionConfig } from "@agent-harness/sessions/records/index";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { widenings } from "@agent-harness/sessions/SettingsGuard";
import { addSessionMemory, editSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import {
  createMemoryLabel,
  deleteMemoryLabel,
  extractionLabelsOf,
  listMemoryLabels,
  seedMemoryLabels,
  updateMemoryLabel,
} from "@agent-harness/sessions/services/SessionMemoryLabels";
import { updateSessionSettings } from "@agent-harness/sessions/services/SessionSettings";
import { applySessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { asTenantAdmin } from "../db/support";
import { factWorld } from "./MemorySupport";

// The label registry (docs/MEMORY.md, "Labels"): seeding, the labels methods, what a person's write may use. The model's side
// (what extraction keeps) is in JournalPins.test.ts.

const ann = AiCallerSchema.parse({ id: "ann" });
const cfg = (config: object): SessionConfig => SessionConfigSchema.parse(config);

async function world() {
  const made = await factWorld();
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents: null, heartbeatSeconds: 0 });
  const admin = asTenantAdmin(env);
  // a session type that says which session graph it runs: settings that name `graph` need it
  await applySessionTypeSettings(env, { caller: ann, code: made.session.sessionType, config: {}, runtime: { graph: "chat", harness: null } });
  await seedMemoryLabels(made.uow, "acme");
  const names = async () => (await made.uow.memoryLabels.list("acme")).map((label) => label.name);
  const byName = async (name: string) => (await made.uow.memoryLabels.get("acme", name))!;
  const mode = async (value: "off" | "existing" | "create") => {
    await updateSessionSettings(env, { caller: ann, sessionId: made.session.id, config: cfg({ operations: { memory: { options: { labels: { mode: value } } } } }) });
  };
  return { ...made, env, admin, names, byName, mode };
}

describe("the registry", () => {
  test("the system labels are seeded once, as categories, whatever the number of seedings", async () => {
    const w = await world();
    await seedMemoryLabels(w.uow, "acme");
    await seedMemoryLabels(w.uow, "acme");
    const listed = (await listMemoryLabels(w.env, { tenant: "acme", caller: ann })).items;
    expect(listed.map((label) => [label.name, label.purpose, label.system, label.origin])).toEqual(
      SYSTEM_MEMORY_LABELS.map((seed) => [seed.name, "category", true, "seed"]).sort(),
    );
  });

  test("a label is the tenant's own: another tenant has only the seed", async () => {
    const w = await world();
    await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "Billing" });
    expect(await w.names()).toContain("billing");
    expect((await listMemoryLabels(w.env, { tenant: "other", caller: ann })).items.map((label) => label.name)).not.toContain("billing");
  });

  test.each([
    ["rename", { name: "renamed" }],
    ["change the purpose", { purpose: "tag" as const }],
  ])("a system label cannot %s, and its description can change", async (_name, change) => {
    const w = await world();
    const fact = await w.byName("fact");
    await expect(updateMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: fact.id, ...change })).rejects.toMatchObject({ code: "memory_label_system" });
    const described = await updateMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: fact.id, description: "true things" });
    expect(described.label.description).toBe("true things");
  });

  test("a system label cannot be removed", async () => {
    const w = await world();
    const fact = await w.byName("fact");
    await expect(deleteMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: fact.id })).rejects.toMatchObject({ code: "memory_label_system" });
  });

  test.each([
    ["a name taken, in another case", { name: "FACT" }, "memory_label_exists"],
    ["a repo tag", { name: "repo:a/b" }, "memory_label_invalid"],
    ["not a name", { name: "no spaces" }, "memory_label_invalid"],
  ])("creating %s is refused", async (_name, input, code) => {
    const w = await world();
    await expect(createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, ...input })).rejects.toMatchObject({ code });
  });

  test("a tenant administrator or an operator changes the registry, nobody else", async () => {
    const w = await world();
    // the default policy lets every caller configure types, so a policy that keeps it to the operator
    const operators = { ...w.env, access: new (class extends OwnerOnly { override canConfigureTypes = (caller: { id: string }) => caller.id === "operator"; })() };
    await expect(createMemoryLabel(operators, { tenant: "acme", caller: ann, name: "x" })).rejects.toMatchObject({ code: "memory_admin_forbidden" });
    const operator = AiCallerSchema.parse({ id: "operator" });
    expect((await createMemoryLabel(operators, { tenant: "acme", caller: operator, name: "x" })).label.name).toBe("x");
  });
});

describe("renaming and removing a label that facts carry", () => {
  async function carried() {
    const w = await world();
    const { label } = await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "infra", purpose: "category" });
    await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "ops" });
    const asKind = await w.fact("kind use", { kind: "infra" });
    const asTag = await w.fact("tag use", { tags: ["infra", "ops"] });
    return { ...w, label, asKind, asTag };
  }
  const del = (w: Awaited<ReturnType<typeof carried>>, more: object) =>
    deleteMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: w.label.id, ...more });

  test("a rename rewrites the kind and the tags of the facts that carry it", async () => {
    const w = await carried();
    const done = await updateMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: w.label.id, name: "platform" });
    expect(done.rewritten).toBe(2);
    expect((await w.uow.memories.get(w.asKind.id))?.kind).toBe("platform");
    expect((await w.uow.memories.get(w.asTag.id))?.tags).toEqual(["ops", "platform"]);
  });

  test("a label in use is refused, with how many facts use it", async () => {
    const w = await carried();
    await expect(del(w, {})).rejects.toMatchObject({ code: "memory_label_in_use", detail: { facts: 2, as_kind: 1 } });
    expect(await w.names()).toContain("infra");
  });

  test("reassigning gives the facts the other label, as kind and as tag", async () => {
    const w = await carried();
    await del(w, { reassignTo: "decision" });
    expect((await w.uow.memories.get(w.asKind.id))?.kind).toBe("decision");
    expect((await w.uow.memories.get(w.asTag.id))?.tags).toEqual(["decision", "ops"]);
    expect(await w.names()).not.toContain("infra");
  });

  test("a kind cannot be reassigned to a tag, nor stripped", async () => {
    const w = await carried();
    await expect(del(w, { reassignTo: "ops" })).rejects.toMatchObject({ code: "memory_label_invalid" });
    await expect(del(w, { strip: true })).rejects.toMatchObject({ code: "memory_label_in_use" });
  });

  test("stripping takes a tag off the facts and leaves the rest", async () => {
    const w = await carried();
    const ops = await w.byName("ops");
    await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "temp" });
    const fact = await w.fact("temp use", { tags: ["temp", "ops"] });
    const temp = await w.byName("temp");
    await expect(deleteMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: temp.id })).rejects.toMatchObject({ code: "memory_label_in_use" });
    await deleteMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, labelId: temp.id, strip: true });
    expect((await w.uow.memories.get(fact.id))?.tags).toEqual(["ops"]);
    expect(ops.name).toBe("ops");
  });

  test("the usage counts the standing facts that carry a label", async () => {
    const w = await carried();
    const usage = Object.fromEntries((await listMemoryLabels(w.env, { tenant: "acme", caller: ann })).items.map((label) => [label.name, label.usage]));
    expect(usage).toMatchObject({ infra: 2, ops: 1, fact: 1, decision: 0 });
  });
});

describe("what a person's write may use (operations.memory.options.labels.mode)", () => {
  test.each([
    ["existing refuses a kind that is not a label", "existing", { kind: "gossip" }, "memory_kind_not_allowed"],
    ["off refuses a kind that is not a label", "off", { kind: "gossip" }, "memory_kind_not_allowed"],
  ] as const)("%s", async (_name, mode, input, code) => {
    const w = await world();
    await w.mode(mode);
    await expect(addSessionMemory(w.env, { caller: ann, sessionId: w.session.id, statement: "x", ...input })).rejects.toMatchObject({ code });
  });

  test("create registers a new kind as the person's label, and a tag-only label is no kind", async () => {
    const w = await world();
    const { memory } = await addSessionMemory(w.env, { caller: ann, sessionId: w.session.id, kind: "Gossip", statement: "x" });
    expect(memory.kind).toBe("gossip");
    expect(await w.byName("gossip")).toMatchObject({ purpose: "category", origin: "user", createdBy: "ann" });
    await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "just-a-tag" });
    await expect(addSessionMemory(w.env, { caller: ann, sessionId: w.session.id, kind: "just-a-tag", statement: "y" })).rejects.toMatchObject({ code: "memory_kind_not_allowed" });
  });

  test.each([
    ["existing refuses an unknown tag", "existing", ["nope"], "memory_label_invalid"],
    ["off refuses an unknown tag", "off", ["nope"], "memory_label_invalid"],
  ] as const)("%s", async (_name, mode, tags, code) => {
    const w = await world();
    const old = await w.fact("likes tea");
    await w.mode(mode);
    await expect(editSessionMemory(w.env, { caller: ann, memoryId: old.id, tags: [...tags] })).rejects.toMatchObject({ code });
  });

  test("create registers a new tag; a known one and a repo tag pass in every mode", async () => {
    const w = await world();
    const old = await w.fact("likes tea");
    const edited = await editSessionMemory(w.env, { caller: ann, memoryId: old.id, tags: ["fresh"] });
    expect(await w.byName("fresh")).toMatchObject({ purpose: "tag", origin: "user" });
    await w.mode("existing");
    const again = await editSessionMemory(w.env, { caller: ann, memoryId: edited.memory.id, tags: ["fresh", "repo:a/b"] });
    expect(again.memory.tags).toEqual(["fresh", "repo:a/b"]);
  });

  test("the type's closed kinds list stays closed, whatever the registry holds", async () => {
    const w = await world();
    await updateSessionSettings(w.env, { caller: ann, sessionId: w.session.id, config: cfg({ operations: { memory: { options: { kinds: ["fact"] } } } }) });
    await expect(addSessionMemory(w.env, { caller: ann, sessionId: w.session.id, kind: "decision", statement: "x" })).rejects.toMatchObject({ code: "memory_kind_not_allowed" });
  });
});

describe("the mode in the settings", () => {
  test.each([
    ["nothing set is create", {}, "create"],
    ["the key", { operations: { memory: { options: { labels: { mode: "existing" } } } } }, "existing"],
    ["off", { operations: { memory: { options: { labels: { mode: "off" } } } } }, "off"],
  ])("%s", (_name, config, mode) => {
    expect(memoryLabelsMode(cfg(config))).toBe(mode as never);
  });

  test("the deprecated tags key is gone: it is refused", () => {
    expect(() => cfg({ graph: { memory: { tags: "known" } } })).toThrow();
  });

  test.each([
    ["the type is create: nothing is wider", "create", "create", []],
    ["existing under create is narrower", "create", "existing", []],
    ["create under existing is wider", "existing", "create", ["operations.memory.options.labels.mode"]],
    ["existing under off is wider", "off", "existing", ["operations.memory.options.labels.mode"]],
  ])("a session's layer: %s", (_name, typeMode, sessionMode, wider) => {
    const layer = (mode: string) => cfg({ operations: { memory: { options: { labels: { mode } } } } });
    expect(widenings(layer(typeMode), layer(sessionMode))).toEqual(wider);
  });

  test("a type that says nothing is create: a session may say create", () => {
    expect(widenings(cfg({}), cfg({ operations: { memory: { options: { labels: { mode: "create" } } } } }))).toEqual([]);
  });
});

describe("what the extraction is told", () => {
  test.each([
    ["off lists the kinds and no tags", "off", { kinds: 5, tags: 0 }],
    ["existing lists the registry", "existing", { kinds: 5, tags: 6 }],
    ["create lists the registry", "create", { kinds: 5, tags: 6 }],
  ] as const)("%s", async (_name, mode, counts) => {
    const w = await world();
    await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "infra", purpose: "category" });
    await createMemoryLabel(w.admin.env, { tenant: "acme", caller: w.admin.caller, name: "ops" });
    const told = await extractionLabelsOf(w.uow, "acme", mode);
    expect({ kinds: told.kinds.length, tags: told.tags.length }).toEqual(counts);
    expect(told.mode).toBe(mode);
  });
});
