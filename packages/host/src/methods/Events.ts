/**
 * The event log for a client (`events.subscribe`, `events.read`): the stored events of the bus whose type matches a topic pattern. The bus tells
 * everybody everything, so readers require recorded Host-tenant provenance before checking the caller's resource access. Deleted sessions
 * retain their tenant and owner; unknown provenance fails closed. Only the explicit UI/plugin metadata types and the restart notice are deployment-global; any other event without a session or a project goes to its `owner_id` and to an operator.
 */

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

/** A plugin collection change wake: `plugin.<plugin>.<collection>.<op>` (four segments; `plugin.enabled` has two). */
export const isPluginDataWake = (type: string): boolean => type.startsWith(PLUGIN_DATA_EVENT_PREFIX) && type.split(".").length === 4;

const PUBLIC_METADATA = new Set<string>([
  EventType.UiPluginInstalled, EventType.UiPluginRemoved, EventType.UiPluginChanged,
  EventType.PluginEnabled, EventType.PluginDisabled,
  // Host-wide custom tool groups: the event carries a group id only, no session, so no tenant.
  EventType.ToolGroupsChanged,
  // Host-wide script tools (and the skills linked to them): the event carries a tool name and a scope only.
  EventType.ScriptToolsChanged,
  // Host-wide browser access profiles: the event carries a profile id only.
  EventType.BrowserProfilesChanged,
  // Host-wide computer access profiles: the event carries a profile id only.
  EventType.ComputerProfilesChanged,
]);

/** Sessionless, projectless events every caller of the tenant may see: the plugin metadata and the host's restart notice. */
export const DEPLOYMENT_WIDE: ReadonlySet<string> = new Set<string>([...PUBLIC_METADATA, EventType.HostRestarting]);

/** Old sensitive facts without provenance are withheld, including tombstones and arbitrary sessionless payloads. */
export function eventInHostTenant(host: Pick<OpsHost, "tenant">, event: BusEvent): boolean {
  // Inbound hook data is an untrusted request body, not producer-attested authority (even when it contains a tenant key).
  if (event.type.startsWith("external.")) return false;
  const tenant = event.data["tenant"];
  return tenant === host.tenant || (tenant === undefined && PUBLIC_METADATA.has(event.type));
}

/**
 * A plugin change wake carries the scope of the record: a user scope is for that user only, a project scope for who may view the
 * project, a session scope for who may view the session, the global scope for any caller of the tenant. Any other scope kind is denied.
 */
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

/** Whether the caller may be told this event (see the file comment). */
export async function mayReceive(host: OpsHost, caller: AiCaller, event: BusEvent): Promise<boolean> {
  if (!eventInHostTenant(host, event)) return false;
  const sessionId = event.data["session_id"];
  // a notification is for one person (`recipient_id`): nobody else is told, an operator included; checked before the session view.
  // An old event with no `recipient_id` keeps the session rule below.
  const recipient = event.data["recipient_id"];
  if ((event.type === EventType.NotificationCreated || event.type === EventType.NotificationSeen) && typeof recipient === "string" && recipient !== "") {
    return recipient === caller.id;
  }
  if (event.type === EventType.SessionDeleted) {
    if (typeof sessionId !== "string" || sessionId === "") return false;
    if (event.data["owner_id"] === caller.id) return true;
    // a member of the project the session was bound to is told too (the tombstone names it); only under a policy with project roles
    const bound = event.data["project_id"];
    return typeof bound === "string" && bound !== "" && (await host.withEnv(async (env) => isProjectMember(env, caller, bound)));
  }
  // an event a plugin published (the host stamps source `plugin:<id>`, and the tenant checked above) is host-wide in the tenant, like the tool group
  // events: no scope. Decided by source, so a four-segment `plugin.<p>.<x>.<op>` type from a plugin is not read as a data wake (the host source is).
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
    // no session and no project: fail closed. Only the deployment-wide types, the owner (`owner_id`) and an operator see it
    return DEPLOYMENT_WIDE.has(event.type) || event.data["owner_id"] === caller.id || isOperator(host, caller);
  });
}

/** A page of the caller's events after `after` (0: from the floor): at most `limit`, scanning on when the caller may not see a whole page. */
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
        events.push(event);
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

/** The caller's events after `options.after` (a gap first when it is older than the bus keeps), then the live ones, until the signal aborts. */
export async function* eventsView(host: OpsHost, bus: Bus, options: EventsOptions): AsyncGenerator<BusEvent | BusGap, void, undefined> {
  for await (const item of bus.subscribe([...options.types], { ...(options.after === undefined ? {} : { after: options.after }), ...(options.signal === undefined ? {} : { signal: options.signal }) })) {
    if ("kind" in item && item.kind === "gap") {
      yield item;
    } else if (await mayReceive(host, options.caller, item as BusEvent)) {
      yield item as BusEvent;
    }
  }
}
