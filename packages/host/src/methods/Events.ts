
import { PluginDataScope } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType, PLUGIN_DATA_EVENT_PREFIX, PLUGIN_EVENT_SOURCE_PREFIX } from "@agent-harness/event-bus";
import type { Bus, BusEvent, BusGap } from "@agent-harness/event-bus";
import type { OpsHost } from "./Context";
import { isOperator } from "./Admin";
import { canViewSession, isProjectMember } from "./SessionAccess";
import { ProjectAction, projectAllowed, withProjectPeople } from "@agent-harness/sessions/services";

export type ReadEventsInput = { readonly caller: AiCaller; readonly types: readonly string[]; readonly after?: number; readonly limit?: number };
export type ReadEventsOutput = { readonly events: readonly BusEvent[]; readonly floor: number; readonly head: number };
export type EventsOptions = { readonly caller: AiCaller; readonly types: readonly string[]; readonly after?: number; readonly signal?: AbortSignal };

const MAX_PAGE = 500;

export const isPluginDataWake = (type: string): boolean => type.startsWith(PLUGIN_DATA_EVENT_PREFIX) && type.split(".").length === 4;

const PUBLIC_METADATA = new Set<string>([
  EventType.UiPluginInstalled, EventType.UiPluginRemoved, EventType.UiPluginChanged,
  EventType.PluginEnabled, EventType.PluginDisabled,
  EventType.EmbeddingChanged,
  EventType.SystemPromptChanged,
  EventType.ToolGroupsChanged,
  EventType.ScriptToolsChanged,
  EventType.BrowserProfilesChanged,
  EventType.ComputerProfilesChanged,
]);

export const DEPLOYMENT_WIDE: ReadonlySet<string> = new Set<string>([...PUBLIC_METADATA, EventType.HostRestarting]);

export function eventInHostTenant(host: Pick<OpsHost, "tenant">, event: BusEvent): boolean {
  if (event.type.startsWith("external.")) return false;
  const tenant = event.data["tenant"];
  return tenant === host.tenant || (tenant === undefined && PUBLIC_METADATA.has(event.type));
}

async function mayReceivePluginWake(host: OpsHost, caller: AiCaller, event: BusEvent): Promise<boolean> {
  const kind = event.data["scope_kind"];
  const id = event.data["scope_id"];
  if (typeof kind !== "string" || typeof id !== "string" || id === "") return false;
  switch (kind) {
    case PluginDataScope.User:
      return caller.id === id;
    case PluginDataScope.Project:
      return await host.withEnv(async (env) => {
        const project = await env.uow.projects.get(host.tenant, id);
        const access = withProjectPeople(env.access, await env.uow.projectPeople.list(id), host.tenant);
        return project !== null && projectAllowed(access, caller, project, ProjectAction.View);
      });
    case PluginDataScope.Session:
      return await host.withEnv(async (env) => {
        const session = await env.uow.sessions.get(id);
        return session !== null && (await canViewSession(host, env, caller, session));
      });
    case PluginDataScope.Global:
      return true;
    default:
      return false;
  }
}

export async function mayReceive(host: OpsHost, caller: AiCaller, event: BusEvent): Promise<boolean> {
  if (!eventInHostTenant(host, event)) return false;
  const sessionId = event.data["session_id"];
  const recipient = event.data["recipient_id"];
  if ((event.type === EventType.NotificationCreated || event.type === EventType.NotificationSeen) && typeof recipient === "string" && recipient !== "") {
    return recipient === caller.id;
  }
  if (event.type === EventType.SessionDeleted) {
    if (typeof sessionId !== "string" || sessionId === "") return false;
    if (event.data["owner_id"] === caller.id) return true;
    const bound = event.data["project_id"];
    return typeof bound === "string" && bound !== "" && (await host.withEnv(async (env) => isProjectMember(env, caller, bound)));
  }
  if (event.source.startsWith(PLUGIN_EVENT_SOURCE_PREFIX)) return true;
  if (isPluginDataWake(event.type)) {
    return await mayReceivePluginWake(host, caller, event);
  }
  return await host.withEnv(async (env) => {
    if (typeof sessionId === "string" && sessionId !== "") {
      const session = await env.uow.sessions.get(sessionId);
      return session !== null && (await canViewSession(host, env, caller, session));
    }
    const projectId = event.data["project_id"];
    if (typeof projectId === "string" && projectId !== "") {
      if (event.type === EventType.ProjectDeleted) return event.data["owner_id"] === caller.id;
      const project = await env.uow.projects.get(host.tenant, projectId);
      const access = withProjectPeople(env.access, await env.uow.projectPeople.list(projectId), host.tenant);
      return project !== null && projectAllowed(access, caller, project, ProjectAction.View);
    }
    return DEPLOYMENT_WIDE.has(event.type) || event.data["owner_id"] === caller.id || isOperator(host, caller);
  });
}

/** Keep old rename attribution in the private log, never in the public project fact. */
function projectFactView(event: BusEvent): BusEvent {
  if (event.type !== EventType.ProjectUpdated || event.source !== "host") return event;
  const data = { ...event.data };
  delete data["actor_id"];
  delete data["actor_kind"];
  delete data["operation_id"];
  return { ...event, data };
}

export async function readEventsOf(host: OpsHost, bus: Bus, input: ReadEventsInput): Promise<ReadEventsOutput> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), MAX_PAGE);
  const events: BusEvent[] = [];
  let cursor = input.after ?? 0;
  let floor = 0;
  let head = 0;
  for (;;) {
    const page = await bus.read([...input.types], cursor, limit);
    floor = page.floor;
    head = page.head;
    for (const event of page.events) {
      cursor = event.seq;
      if (await mayReceive(host, input.caller, event)) {
        events.push(projectFactView(event));
        if (events.length >= limit) {
          return { events, floor, head };
        }
      }
    }
    if (page.events.length < limit) {
      return { events, floor, head };
    }
  }
}

export async function* eventsView(host: OpsHost, bus: Bus, options: EventsOptions): AsyncGenerator<BusEvent | BusGap, void, undefined> {
  for await (const item of bus.subscribe([...options.types], { ...(options.after === undefined ? {} : { after: options.after }), ...(options.signal === undefined ? {} : { signal: options.signal }) })) {
    if ("kind" in item && item.kind === "gap") {
      yield item;
    } else if (await mayReceive(host, options.caller, item as BusEvent)) {
      yield projectFactView(item as BusEvent);
    }
  }
}
