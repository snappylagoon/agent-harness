import { afterAll, beforeAll, expect, test } from "bun:test";
import { AgentRole, AiCallerSchema, agentToYaml, parseAgentYaml } from "@agent-harness/core";
import { createHost, boundAgentOverlay } from "@agent-harness/host";
import { initializePersonalities, resolvePersonality, snapshotCouncilMember } from "@agent-harness/host/Personalities";
import { PERSONALITIES_ID, PERSONALITY_SEEDS, PersonalityCollection, MemberKind, selectedPersonality, CouncilRunner, COUNCIL_SESSION_TYPE, type CouncilInvocation, type CouncilPort, type CouncilSessionRoster } from "@agent-harness/plugin-council";
import type { DataService } from "@agent-harness/plugin-data";
import { hostPluginDataDelete, hostPluginDataBatch, hostPluginDataUpdate } from "@agent-harness/host/methods/PluginData";
import { newSession } from "@agent-harness/sessions/records";

let host: Awaited<ReturnType<typeof createHost>>;
const globalScope = { kind: "global", id: "global" };
const userScope = { kind: "user", id: "personality-owner" };
const caller = AiCallerSchema.parse({ id: userScope.id });
const parsed = parseAgentYaml("version: 1\nagent: assistant\ndescription: Assistant\ninstructions: Base instruction.\npersonality: analyst\n");
if (!parsed.ok) throw new Error("Invalid personality fixture");
const definition = parsed.definition;
const prompts = () => (host.kernel.root.get("data") as DataService).find(PERSONALITIES_ID, PersonalityCollection.Prompts)!;
const assignments = () => (host.kernel.root.get("data") as DataService).find(PERSONALITIES_ID, PersonalityCollection.Assignments)!;

beforeAll(async () => {
  host = await createHost({ plugins: [
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
    { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: ["personalities/prompts", "personalities/assignments"] } },
  ], loops: { embedding: false, files: false, recovery: false, turns: false } });
}, 20_000);
afterAll(async () => { await host?.dispose(); });

test("the six seeds are available with Council disabled, and restarting initialization preserves edits", async () => {
  expect((await prompts().list({ scopes: [globalScope] })).rows.map((row) => row.id).sort()).toEqual(PERSONALITY_SEEDS.map((one) => one.id).sort());
  const row = await prompts().get("researcher", [globalScope]);
  await prompts().update("researcher", { name: "Researcher", text: "Edited analytical perspective." }, { scope: globalScope, expectedVersion: row!.version });
  await initializePersonalities(host.kernel.root);
  expect((await prompts().get("researcher", [globalScope]))?.data["text"]).toBe("Edited analytical perspective.");
});

test.each([
  ["reviewer", "skeptic", "analyst", "reviewer"],
  [null, "skeptic", "analyst", null],
  [undefined, "skeptic", "analyst", "skeptic"],
  [undefined, null, "analyst", null],
  [undefined, undefined, "analyst", "analyst"],
  [undefined, undefined, undefined, null],
] as const)("selection precedence %j %j %j", (explicit, assignment, defined, expected) => {
  expect(selectedPersonality(explicit, assignment, defined)).toBe(expected);
});

test("personality roundtrips without changing agent abilities", () => {
  const roundtrip = parseAgentYaml(agentToYaml(definition));
  expect(roundtrip.ok && roundtrip.definition).toEqual(definition);
  expect(definition.tools).toBeUndefined();
});

test.each([AgentRole.Subagent, AgentRole.Delegate])("a %s binding retains its instructions", async (role) => {
  const overlay = boundAgentOverlay(host.kernel.root);
  const session = newSession({ agentRef: "assistant", sessionType: "subagent", ownerId: userScope.id });
  const binding = { agentId: "assistant", agentRevision: parsed.revision, role, definitionSnapshot: { definition, instructions: definition.instructions! } };
  const options = { binding, personalityResolved: true } as unknown as Parameters<typeof overlay>[1];
  expect((await overlay(session, options))?.instructions).toBe("Base instruction.");
});

test("an existing binding reads assignment changes on the next turn", async () => {
  const overlay = boundAgentOverlay(host.kernel.root);
  const session = newSession({ agentRef: "assistant", sessionType: "chat", ownerId: userScope.id });
  const binding = { agentId: "assistant", agentRevision: parsed.revision, role: AgentRole.Primary, definitionSnapshot: { definition, instructions: definition.instructions! } };
  const options = { binding, runtime: null, commit: async () => {} } as unknown as Parameters<typeof overlay>[1];
  const first = await overlay(session, options);
  expect(first?.instructions).toContain(PERSONALITY_SEEDS[0].text);
  await assignments().upsert("assistant", { personality: "skeptic" }, { scope: userScope });
  const second = await overlay(session, options);
  expect(second?.instructions).toContain(PERSONALITY_SEEDS[1].text);
  expect(second?.instructions).not.toContain(PERSONALITY_SEEDS[0].text);
  await assignments().upsert("assistant", { personality: null }, { scope: userScope });
  expect((await overlay(session, options))?.instructions).toBe("Base instruction.");
});

test("Council snapshots survive prompt edits and a missing custom prompt clears gracefully", async () => {
  await prompts().create({ name: "Custom", text: "Original perspective." }, { scope: globalScope, id: "custom" });
  const member = await snapshotCouncilMember(host.kernel.root, userScope.id, { kind: MemberKind.Model, model: "fake", personality: "custom" });
  await prompts().update("custom", { name: "Custom", text: "Changed perspective." }, { scope: globalScope });
  expect(member.personalitySnapshot?.text).toBe("Original perspective.");
  await prompts().delete("custom", { scope: globalScope });
  expect(await resolvePersonality(host.kernel.root, userScope.id, undefined, undefined, "custom")).toBeNull();
});

test.each(["single", "batch"])("built-in prompt deletion is refused through %s writes", async (kind) => {
  const input = { caller, plugin: PERSONALITIES_ID, collection: PersonalityCollection.Prompts };
  const result = kind === "single" ? hostPluginDataDelete(host, { ...input, id: "analyst" })
    : hostPluginDataBatch(host, { ...input, ops: [{ op: "delete", id: "analyst" }] });
  await expect(result).rejects.toThrow("cannot be deleted");
});

test("global prompt edits respect the configuration policy", async () => {
  const root = host.kernel.root;
  const fakeHost = { kernel: { root: { get: (name: string) => name === "access" ? { policy: { canConfigureTypes: () => false } } : root.get(name as never) } }, tenant: host.tenant, withEnv: host.withEnv.bind(host) } as unknown as typeof host;
  await expect(hostPluginDataUpdate(fakeHost, { caller, plugin: PERSONALITIES_ID, collection: PersonalityCollection.Prompts, id: "analyst", data: { name: "Analyst", text: "Denied." } })).rejects.toThrow("may not write");
});

test("Council persists resolved members and sends shared instructions and skills outside the question", async () => {
  const data = host.kernel.root.get("data") as DataService;
  const manifest = { tier: "document", schema_version: 1, schema: { type: "object" }, fields: {} } as const;
  const presets = await data.collection("personality-test", { ...manifest, name: "presets", scopes: ["user"] });
  const runs = await data.collection("personality-test", { ...manifest, name: "runs", scopes: ["session"] });
  const runner = new CouncilRunner(presets, runs, () => () => {});
  const invoked: CouncilInvocation[] = [];
  const origin = { sessionId: "personality-council", timelineId: "timeline", turnId: null, caller };
  const reply = { text: "Answer", model: "fake", totalTokens: 1, elapsedMs: 1, endedAt: new Date().toISOString() };
  const port: CouncilPort = {
    prepare: async () => ({ origin, context: "Context data", model: "fake", sessionType: COUNCIL_SESSION_TYPE, skillInstructions: "Selected skill instruction" }),
    snapshotMember: (member, userId) => snapshotCouncilMember(host.kernel.root, userId, member),
    invoke: async (input) => { invoked.push(input); return reply; },
  };
  const roster = {
    sharedInstructions: "Shared perspective", members: [{ kind: MemberKind.Model, model: "fake", personality: "skeptic", role: "Historical label" }],
    chair: { kind: MemberKind.Model, model: "fake", personality: "chair" },
  } as CouncilSessionRoster;
  const timer = setTimeout(() => { throw new Error("STALE: personality Council completion"); }, 3000);
  let result;
  try { result = await runner.runTurn(port, { sessionId: origin.sessionId, caller, focus: "User question", turnId: "turn-1" }, new AbortController().signal, { roster, execute: async () => reply }); } finally { clearTimeout(timer); }
  const saved = await runs.get(result!.id, [{ kind: "session", id: origin.sessionId }]);
  const member = invoked.find((one) => one.member.personality === "skeptic")!;
  expect(member.instructions).toBe("Shared perspective\n\nSelected skill instruction");
  expect(member.prompt).toBe(JSON.stringify({ question: "User question", context: "Context data" }));
  expect(member.member.personalitySnapshot?.text).toBe(PERSONALITY_SEEDS[1].text);
});
