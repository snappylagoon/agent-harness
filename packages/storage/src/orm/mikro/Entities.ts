
import type { EntitySchema } from "@mikro-orm/core";
import { HARNESS_SESSION_ENTITIES, HARNESS_SESSION_ENTITY_OF_RECORD } from "./EntitiesHarnessSessions";
export * from "./EntitiesHarnessSessions";
import { SelfEditJobEntity } from "./EntitiesSelfEdit";
import { AUTOMATION_ENTITIES, AUTOMATION_ENTITY_OF_RECORD } from "./EntitiesAutomation";
export * from "./EntitiesAutomation";

import type { RecordEntity } from "./Columns";
import { AGENTS_ENTITIES, AGENTS_ENTITY_OF_RECORD } from "./EntitiesAgents";
import { VERSIONS_ENTITIES, VERSIONS_ENTITY_OF_RECORD } from "./EntitiesVersions";
import { VIEWS_ENTITIES, VIEWS_ENTITY_OF_RECORD } from "./EntitiesViews";
import { AUTH_ENTITIES, AUTH_ENTITY_OF_RECORD } from "./EntitiesAuth";
import { CORE_ENTITIES, CORE_ENTITY_OF_RECORD } from "./EntitiesCore";
import { ASKS_ENTITIES, ASKS_ENTITY_OF_RECORD } from "./EntitiesAsks";
import { EVENTS_ENTITIES, EVENTS_ENTITY_OF_RECORD } from "./EntitiesEvents";
import { NOTIFICATIONS_ENTITIES, NOTIFICATIONS_ENTITY_OF_RECORD } from "./EntitiesNotifications";
import { WEBHOOKS_ENTITIES, WEBHOOKS_ENTITY_OF_RECORD } from "./EntitiesWebhooks";
import { FILES_ENTITIES, FILES_ENTITY_OF_RECORD } from "./EntitiesFiles";
import { LABELS_ENTITIES, LABELS_ENTITY_OF_RECORD } from "./EntitiesLabels";
export * from "./EntitiesLabels";
import { ISSUES_ENTITIES, ISSUES_ENTITY_OF_RECORD } from "./EntitiesIssues";
import { MEMORY_ENTITIES, MEMORY_ENTITY_OF_RECORD } from "./EntitiesMemory";
import { OPERATIONS_ENTITIES, OPERATIONS_ENTITY_OF_RECORD } from "./EntitiesOperations";
import { PROJECTS_ENTITIES, PROJECTS_ENTITY_OF_RECORD } from "./EntitiesProjects";
import { SESSION_FOLDERS_ENTITIES, SESSION_FOLDERS_ENTITY_OF_RECORD } from "./EntitiesSessionFolders";
import { RECORDS_ENTITIES, RECORDS_ENTITY_OF_RECORD } from "./EntitiesRecords";
import { SECRETS_ENTITIES, SECRETS_ENTITY_OF_RECORD } from "./EntitiesSecrets";
import { SEARCH_ENTITIES, SEARCH_ENTITY_OF_RECORD } from "./EntitiesSearch";
import { BROWSER_PROFILES_ENTITIES, BROWSER_PROFILES_ENTITY_OF_RECORD } from "./EntitiesBrowserProfiles";
import { COMPUTER_PROFILES_ENTITIES, COMPUTER_PROFILES_ENTITY_OF_RECORD } from "./EntitiesComputerProfiles";
import { LINEAGE_ENTITIES, LINEAGE_ENTITY_OF_RECORD } from "./EntitiesLineage";
import { TOOL_GROUPS_ENTITIES, TOOL_GROUPS_ENTITY_OF_RECORD } from "./EntitiesToolGroups";
import { PLUGIN_DATA_ENTITIES, PLUGIN_DATA_ENTITY_OF_RECORD } from "./EntitiesPluginData";
import { PLUGIN_GRANTS_ENTITIES } from "./EntitiesPluginGrants";
import { TIMERS_ENTITIES, TIMERS_ENTITY_OF_RECORD } from "./EntitiesTimers";

export * from "./EntitiesAgents";
export * from "./EntitiesAsks";
export * from "./EntitiesAuth";
export * from "./EntitiesBrowserProfiles";
export * from "./EntitiesComputerProfiles";
export * from "./EntitiesCore";
export * from "./EntitiesEvents";
export * from "./EntitiesWebhooks";
export * from "./EntitiesFiles";
export * from "./EntitiesIssues";
export * from "./EntitiesLineage";
export * from "./EntitiesMemory";
export * from "./EntitiesNotifications";
export * from "./EntitiesOperations";
export * from "./EntitiesPluginData";
export * from "./EntitiesPluginGrants";
export * from "./EntitiesProjects";
export * from "./EntitiesSessionFolders";
export * from "./EntitiesRecords";
export * from "./EntitiesSearch";
export * from "./EntitiesSecrets";
export * from "./EntitiesTimers";
export * from "./EntitiesToolGroups";
export * from "./EntitiesVersions";
export * from "./EntitiesViews";

export const ENTITIES: readonly EntitySchema<any>[] = [...HARNESS_SESSION_ENTITIES, SelfEditJobEntity, ...CORE_ENTITIES, ...RECORDS_ENTITIES, ...MEMORY_ENTITIES, ...SEARCH_ENTITIES, ...ASKS_ENTITIES, ...FILES_ENTITIES, ...SECRETS_ENTITIES, ...AUTH_ENTITIES, ...AGENTS_ENTITIES, ...PROJECTS_ENTITIES, ...SESSION_FOLDERS_ENTITIES, ...ISSUES_ENTITIES, ...LABELS_ENTITIES, ...OPERATIONS_ENTITIES, ...VERSIONS_ENTITIES, ...VIEWS_ENTITIES, ...EVENTS_ENTITIES, ...NOTIFICATIONS_ENTITIES, ...WEBHOOKS_ENTITIES, ...AUTOMATION_ENTITIES, ...TOOL_GROUPS_ENTITIES, ...LINEAGE_ENTITIES, ...BROWSER_PROFILES_ENTITIES, ...COMPUTER_PROFILES_ENTITIES, ...PLUGIN_DATA_ENTITIES, ...PLUGIN_GRANTS_ENTITIES, ...TIMERS_ENTITIES];

export const ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  ...HARNESS_SESSION_ENTITY_OF_RECORD,
  ...AUTOMATION_ENTITY_OF_RECORD,
  ...TIMERS_ENTITY_OF_RECORD,
  SelfEditJobRecord: { entity: SelfEditJobEntity, fields: ["jobId", "tenant", "sessionId", "callerId", "requestId", "revision", "job"] },
  ...CORE_ENTITY_OF_RECORD,
  ...RECORDS_ENTITY_OF_RECORD,
  ...MEMORY_ENTITY_OF_RECORD,
  ...SEARCH_ENTITY_OF_RECORD,
  ...ASKS_ENTITY_OF_RECORD,
  ...FILES_ENTITY_OF_RECORD,
  ...SECRETS_ENTITY_OF_RECORD,
  ...AUTH_ENTITY_OF_RECORD,
  ...AGENTS_ENTITY_OF_RECORD,
  ...PROJECTS_ENTITY_OF_RECORD,
  ...SESSION_FOLDERS_ENTITY_OF_RECORD,
  ...ISSUES_ENTITY_OF_RECORD,
  ...LABELS_ENTITY_OF_RECORD,
  ...OPERATIONS_ENTITY_OF_RECORD,
  ...VERSIONS_ENTITY_OF_RECORD,
  ...VIEWS_ENTITY_OF_RECORD,
  ...EVENTS_ENTITY_OF_RECORD,
  ...NOTIFICATIONS_ENTITY_OF_RECORD,
  ...WEBHOOKS_ENTITY_OF_RECORD,
  ...TOOL_GROUPS_ENTITY_OF_RECORD,
  ...LINEAGE_ENTITY_OF_RECORD,
  ...BROWSER_PROFILES_ENTITY_OF_RECORD,
  ...COMPUTER_PROFILES_ENTITY_OF_RECORD,
  ...PLUGIN_DATA_ENTITY_OF_RECORD,
};
