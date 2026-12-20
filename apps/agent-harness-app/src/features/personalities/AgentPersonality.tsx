import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PERSONALITIES_ID, PersonalityCollection } from "@agent-harness/plugin-council/Ui";

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { personalityKey } from "./Personalities";
import { PersonalityPicker } from "./PersonalityPicker";

type Assignment = { readonly personality: string | null };
const scope = { scopeKind: "user" } as const;

export function AgentPersonality({ agentId }: { readonly agentId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const collection = client.pluginData.collection<Assignment>(PERSONALITIES_ID, PersonalityCollection.Assignments);
  const queryKey = [...personalityKey, "assignments"] as const;
  const assignments = useQuery({
    queryKey, retry: false,
    queryFn: async () => {
      const byId = new Map<string, { readonly data: Assignment; readonly version: number }>();
      for await (const row of collection.all(scope)) byId.set(row.id, row);
      return byId;
    },
  });
  const active = assignments.data?.get(agentId);
  const save = useMutation({
    mutationFn: async (personality: string | null | undefined) => {
      if (personality === undefined) {
        if (active !== undefined) await collection.delete(agentId, scope);
      } else if (active === undefined) {
        await collection.create({ personality }, { ...scope, id: agentId });
      } else {
        await collection.update(agentId, { personality }, { ...scope, version: active.version });
      }
    },
    onSettled: async () => queries.invalidateQueries({ queryKey }),
  });
  return <Field>
    <FieldLabel htmlFor="agent-personality">Personality</FieldLabel>
    <PersonalityPicker id="agent-personality" inherit inheritedLabel="Agent default" value={active?.data.personality}
      disabled={!assignments.isSuccess || save.isPending} onChange={(choice) => save.mutate(choice)} />
    <FieldDescription>Applies to your next turns with this agent.</FieldDescription>
    {assignments.isError || save.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(assignments.error ?? save.error)}</p> : null}
  </Field>;
}
