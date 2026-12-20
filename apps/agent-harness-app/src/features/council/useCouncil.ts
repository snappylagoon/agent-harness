import { useQuery } from "@tanstack/react-query";
import { COUNCIL_ID, CouncilCollection, presetSchema } from "@agent-harness/plugin-council/Ui";
import type { CouncilRun, Preset } from "@agent-harness/plugin-council/Ui";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { usePluginList } from "../chat/Menus";

// Descendants of the established plugin query key receive committed plugin-data events,
// reconnect recovery and replay invalidation from the app's single bus subscription.
export const councilKeys = {
  presets: [...keys.commands.plugins, COUNCIL_ID, CouncilCollection.Presets] as const,
  runs: (sessionId: string) => [...keys.commands.plugins, COUNCIL_ID, CouncilCollection.Runs, sessionId] as const,
  run: (sessionId: string, id: string) => [...councilKeys.runs(sessionId), id] as const,
};

export function useCouncilAvailable(sessionId: string | null = null) {
  const client = useClient();
  // Plugin lifecycle events invalidate this prefix too, so disabling/re-enabling
  // Council immediately rereads its registration without a per-component subscription.
  const commands = useQuery({
    queryKey: [...keys.commands.plugins, COUNCIL_ID, "availability", sessionId],
    queryFn: async () => (await client.commands.list(sessionId === null ? {} : { sessionId })).items,
    retry: false,
  });
  return commands.data?.some((command) => command.name === COUNCIL_ID && command.enabled && command.allowed && command.standing === "active") === true;
}

export function useCouncilSettingsAvailable() {
  const plugins = usePluginList(true);
  return plugins.data?.some((plugin) => plugin.id === COUNCIL_ID && plugin.enabled && plugin.status === "mounted") === true;
}

export function useCouncilPresets(enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: councilKeys.presets, enabled, retry: false,
    queryFn: async () => {
      const items = [];
      for await (const row of client.pluginData.collection<Preset>(COUNCIL_ID, CouncilCollection.Presets).all({ scopeKind: "user" })) {
        const parsed = presetSchema.safeParse(row.data);
        if (parsed.success) items.push({ ...row, data: parsed.data });
      }
      return items;
    },
  });
}

export function useCouncilRuns(sessionId: string, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: councilKeys.runs(sessionId), enabled, retry: false,
    queryFn: async () => {
      const { items } = await client.pluginData.collection<CouncilRun>(COUNCIL_ID, CouncilCollection.Runs).list({
        scopeKind: "session", scopeId: sessionId, limit: 30, order: [{ field: "created_at", dir: "desc" }],
      });
      return items.map(({ data }) => data);
    },
  });
}

export function useCouncilRun(sessionId: string, id: string, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: councilKeys.run(sessionId, id), enabled, retry: false,
    queryFn: async () => (await client.pluginData.collection<CouncilRun>(COUNCIL_ID, CouncilCollection.Runs).get(id, { scopeKind: "session", scopeId: sessionId })).data,
  });
}
