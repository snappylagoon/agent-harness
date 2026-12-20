import { useQuery } from "@tanstack/react-query";
import { PERSONALITIES_ID, PersonalityCollection, personalityPromptSchema } from "@agent-harness/plugin-council/Ui";
import type { PersonalityPrompt } from "@agent-harness/plugin-council/Ui";

import { keys } from "../../client/Query";
import { useClient } from "../../client/ClientProvider";

export const personalityKey = [...keys.commands.plugins, "personality-prompts"] as const;
export const personalityScope = { scopeKind: "global" } as const;

export function personalityPrompts(client: ReturnType<typeof useClient>) {
  return client.pluginData.collection<PersonalityPrompt>(PERSONALITIES_ID, PersonalityCollection.Prompts);
}

export function usePersonalities() {
  const client = useClient();
  return useQuery({
    queryKey: personalityKey, retry: false,
    queryFn: async () => {
      const prompts = [];
      for await (const row of personalityPrompts(client).all(personalityScope)) {
        const parsed = personalityPromptSchema.safeParse(row.data);
        if (parsed.success) prompts.push({ id: row.id, version: row.version, data: parsed.data });
      }
      return prompts.sort((first, second) => first.data.name.localeCompare(second.data.name));
    },
  });
}
