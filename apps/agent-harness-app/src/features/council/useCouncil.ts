import { useQuery } from "@tanstack/react-query";
import { COUNCIL_ID, COUNCIL_ROSTER_ID, CouncilCollection, boardPresetSchema, presetSchema, readJoin, sessionRosterSchema } from "@agent-harness/plugin-council/Ui";
import type { CouncilBoardPreset, CouncilRun, CouncilSessionRoster, Preset } from "@agent-harness/plugin-council/Ui";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { usePluginList } from "../chat/Menus";

export const councilKeys = {
  presets: [...keys.commands.plugins, COUNCIL_ID, CouncilCollection.Presets] as const,
  boardPresets: [...keys.commands.plugins, COUNCIL_ID, CouncilCollection.BoardPresets] as const,
  runs: (sessionId: string) => [...keys.commands.plugins, COUNCIL_ID, CouncilCollection.Runs, sessionId] as const,
  run: (sessionId: string, id: string) => [...councilKeys.runs(sessionId), id] as const,
  roster: (sessionId: string | null) => [...keys.commands.plugins, COUNCIL_ID, CouncilCollection.Rosters, sessionId] as const,
};

export function useCouncilBoardPresets(enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: councilKeys.boardPresets, enabled, retry: false,
    queryFn: async () => {
      const items = [];
      for await (const row of client.pluginData.collection<CouncilBoardPreset>(COUNCIL_ID, CouncilCollection.BoardPresets).all({ scopeKind: "user" })) {
        const parsed = boardPresetSchema.safeParse(row.data);
        if (parsed.success) items.push({ id: row.id, data: parsed.data });
      }
      return items.sort((first, second) => first.data.name.localeCompare(second.data.name));
    },
  });
}

export function useCouncilRoster(sessionId: string | null, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: councilKeys.roster(sessionId), enabled: enabled && sessionId !== null, retry: false,
    queryFn: async () => {
      if (sessionId === null) return null;
      for await (const row of client.pluginData.collection<CouncilSessionRoster>(COUNCIL_ID, CouncilCollection.Rosters).all({ scopeKind: "session", scopeId: sessionId })) {
        if (row.id === COUNCIL_ROSTER_ID) return sessionRosterSchema.parse(row.data);
      }
      return null;
    },
  });
}

export function useCouncilAvailable(sessionId: string | null = null) {
  const client = useClient();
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
      const runs: CouncilRun[] = [];
      for await (const row of client.pluginData.collection<CouncilRun>(COUNCIL_ID, CouncilCollection.Runs).all({ scopeKind: "session", scopeId: sessionId })) runs.push(readJoin(row.data));
      return runs;
    },
  });
}

export function useCouncilRun(sessionId: string, id: string, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: councilKeys.run(sessionId, id), enabled, retry: false,
    queryFn: async () => readJoin((await client.pluginData.collection<CouncilRun>(COUNCIL_ID, CouncilCollection.Runs).get(id, { scopeKind: "session", scopeId: sessionId })).data),
  });
}
