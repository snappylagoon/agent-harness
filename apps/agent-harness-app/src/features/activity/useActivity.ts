import { useQuery } from "@tanstack/react-query";

import type { MethodResult } from "@agent-harness/client-sdk";
import type { SessionActivity } from "@agent-harness/protocol";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export type ActivityItem = MethodResult<"sessions.activity">["items"][number];

export type ActivityMap = ReadonlyMap<string, SessionActivity>;

const NO_SESSIONS: ActivityMap = new Map();
const NO_PROJECTS: ReadonlySet<string> = new Set();

export const activityBySession = (items: readonly ActivityItem[]): ActivityMap => new Map(items.map((item) => [item.sessionId, item.activity]));

export const activeProjectsOf = (items: readonly ActivityItem[]): ReadonlySet<string> => new Set(items.flatMap((item) => (item.projectId === null ? [] : [item.projectId])));

/** One query for every reader. The bus invalidation tables refresh it: no polling and no subscription of its own. */
function useActivityQuery<T>(select: (items: ActivityItem[]) => T): T | undefined {
  const client = useClient();
  return useQuery({ queryKey: keys.sessions.activity, queryFn: async () => (await client.sessions.activity({})).items, select, retry: false }).data;
}

/** What each session is doing now. A list reads it once and hands each row its value. */
export const useSessionActivity = (): ActivityMap => useActivityQuery(activityBySession) ?? NO_SESSIONS;

/** What one session is doing now, selecting only its own entry from the shared query. */
export const useSessionActivityOf = (sessionId: string | undefined): SessionActivity | undefined =>
  useActivityQuery((items) => (sessionId === undefined ? undefined : items.find((item) => item.sessionId === sessionId)?.activity));

/** The projects with any session, top level or sub-agent, at work. */
export const useActiveProjects = (): ReadonlySet<string> => useActivityQuery(activeProjectsOf) ?? NO_PROJECTS;
