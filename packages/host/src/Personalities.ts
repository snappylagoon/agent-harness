import type { AgentDefinition } from "@agent-harness/core";
import type { IKernel } from "@agent-harness/kernel";
import type { DataService } from "@agent-harness/plugin-data";
import type { Member, PersonalitySnapshot } from "@agent-harness/plugin-council";
import type { HostCouncil } from "./HostCouncil";

type Root = IKernel["root"];
const globalScope = { kind: "global", id: "global" };
const serviceOf = (root: Root) => root.get("data") as DataService | undefined;

export async function initializePersonalities(root: Root, council: HostCouncil): Promise<void> {
  const data = serviceOf(root);
  if (data === undefined) return;
  const manifest = { tier: "document", schema_version: 1, fields: {}, api: "read_write" } as const;
  const prompts = await data.collection(council.personalities.id, { ...manifest, name: council.personalities.collection.Prompts, scopes: ["global"], schema: {
    type: "object", additionalProperties: false, required: ["name", "text"], properties: {
      name: { type: "string", minLength: 1, maxLength: 80 }, text: { type: "string", minLength: 1, maxLength: 12000 },
    },
  } });
  await data.collection(council.personalities.id, { ...manifest, name: council.personalities.collection.Assignments, scopes: ["user"], schema: {
    type: "object", additionalProperties: false, required: ["personality"], properties: { personality: { type: ["string", "null"], minLength: 1, maxLength: 240 } },
  } });
  for (const { id, ...prompt } of council.personalities.seeds) {
    if (await prompts.get(id, [globalScope]) === null) {
      await prompts.create(prompt, { scope: globalScope, id }).catch(async (error: unknown) => {
        if (await prompts.get(id, [globalScope]) === null) throw error;
      });
    }
  }
}

export async function resolvePersonality(root: Root, council: HostCouncil, userId: string, agentId?: string, definition?: AgentDefinition, explicit?: string | null): Promise<PersonalitySnapshot | null> {
  const data = serviceOf(root);
  const assignment = agentId === undefined ? null : await data?.find(council.personalities.id, council.personalities.collection.Assignments)?.get(agentId, [{ kind: "user", id: userId }]);
  const selected = council.personalities.selected(explicit, assignment?.data["personality"] as string | null | undefined, definition?.personality);
  if (selected === null) return null;
  const row = await data?.find(council.personalities.id, council.personalities.collection.Prompts)?.get(selected, [globalScope]);
  if (row == null) return null;
  return { id: row.id, version: row.version, ...council.personalities.promptOf(row.data) };
}

export async function snapshotCouncilMember(root: Root, council: HostCouncil, userId: string, member: Member): Promise<Member> {
  const agentId = member.kind === council.memberKind.Agent ? member.agentId : undefined;
  const registry = root.get("agents");
  const definition = agentId === undefined ? undefined : registry?.get(agentId)?.definition as AgentDefinition | undefined;
  return { ...member, personalitySnapshot: await resolvePersonality(root, council, userId, agentId, definition, member.personality) };
}
