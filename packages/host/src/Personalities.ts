import type { IKernel } from "@agent-harness/kernel";
import type { DataService } from "@agent-harness/plugin-data";
import { PERSONALITIES_ID, PERSONALITY_SEEDS, PersonalityCollection, personalityPromptSchema, selectedPersonality, MemberKind, type Member, type PersonalitySnapshot } from "@agent-harness/plugin-council";
import type { AgentDefinition } from "@agent-harness/core";

type Root = IKernel["root"];
const globalScope = { kind: "global", id: "global" };
const serviceOf = (root: Root) => root.get("data") as DataService | undefined;

export async function initializePersonalities(root: Root): Promise<void> {
  const data = serviceOf(root);
  if (data === undefined) return;
  const manifest = { tier: "document", schema_version: 1, fields: {}, api: "read_write" } as const;
  const prompts = await data.collection(PERSONALITIES_ID, { ...manifest, name: PersonalityCollection.Prompts, scopes: ["global"], schema: {
    type: "object", additionalProperties: false, required: ["name", "text"], properties: {
      name: { type: "string", minLength: 1, maxLength: 80 }, text: { type: "string", minLength: 1, maxLength: 12000 },
    },
  } });
  await data.collection(PERSONALITIES_ID, { ...manifest, name: PersonalityCollection.Assignments, scopes: ["user"], schema: {
    type: "object", additionalProperties: false, required: ["personality"], properties: { personality: { type: ["string", "null"], minLength: 1, maxLength: 240 } },
  } });
  for (const { id, ...prompt } of PERSONALITY_SEEDS) {
    if (await prompts.get(id, [globalScope]) === null) {
      await prompts.create(prompt, { scope: globalScope, id }).catch(async (error: unknown) => {
        if (await prompts.get(id, [globalScope]) === null) throw error;
      });
    }
  }
}

export async function resolvePersonality(root: Root, userId: string, agentId?: string, definition?: AgentDefinition, explicit?: string | null): Promise<PersonalitySnapshot | null> {
  const data = serviceOf(root);
  const assignment = agentId === undefined ? null : await data?.find(PERSONALITIES_ID, PersonalityCollection.Assignments)?.get(agentId, [{ kind: "user", id: userId }]);
  const selected = selectedPersonality(explicit, assignment?.data["personality"] as string | null | undefined, definition?.personality);
  if (selected === null) return null;
  const row = await data?.find(PERSONALITIES_ID, PersonalityCollection.Prompts)?.get(selected, [globalScope]);
  if (row == null) return null;
  return { id: row.id, version: row.version, ...personalityPromptSchema.parse(row.data) };
}

export async function snapshotCouncilMember(root: Root, userId: string, member: Member): Promise<Member> {
  const agentId = member.kind === MemberKind.Agent ? member.agentId : undefined;
  const registry = root.get("agents");
  const definition = agentId === undefined ? undefined : registry?.get(agentId)?.definition as AgentDefinition | undefined;
  return { ...member, personalitySnapshot: await resolvePersonality(root, userId, agentId, definition, member.personality) };
}
