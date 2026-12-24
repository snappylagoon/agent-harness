import { labels } from "./Labels";
import type { MethodDef } from "../Method";
import { selfEdit } from "./SelfEdit";
export { selfEdit, SelfEditCreate, SelfEditStatus, SelfEditExecutionMode, SelfEditCommandPurpose } from "./SelfEdit";
import { admin } from "./Admin";
import { automation as automationScripts } from "./Automation";
import { automationRuns } from "./AutomationRuns";
import { browser } from "./Browser";
import { computer } from "./Computer";
export { AutomationRunView, AutomationGrantView, AutomationArtifactView } from "./AutomationRuns";
const automation = { ...automationScripts, ...automationRuns };
import { agents } from "./Agents";
import { approvals } from "./Approvals";
import { client } from "./Client";
import { commands } from "./Commands";
export { CLIENT_LOG_MAX_EVENTS, CLIENT_LOG_MAX_TEXT, ClientEvent, ClientEventKind } from "./Client";
import { config } from "./Config";
import { events } from "./Events";
import { files } from "./Files";
import { jobs } from "./Jobs";
import { mcp } from "./Mcp";
import { marketplace } from "./Marketplace";
import { memory } from "./Memory";
import { meta } from "./Meta";
import { modelCatalogue } from "./ModelCatalogue";
import { models } from "./Models";
import { notifications } from "./Notifications";
export { SessionHookScriptSchema } from "./Notifications";
import { operations } from "./Operations";
import { issues } from "./Issues";
import { milestones } from "./Milestones";
import { pluginData } from "./PluginData";
import { projects } from "./Projects";
import { prompts } from "./Prompts";
import { userPrompts } from "./UserPrompts";
import { systemPrompt } from "./SystemPrompt";
import { search } from "./Search";
import { sessions } from "./Sessions";
import { subscriptions } from "./Subscriptions";
import { harnesses } from "./Harnesses";
import { speech } from "./Speech";
import { terminals } from "./Terminals";
import { timers } from "./Timers";
import { toolGroups } from "./ToolGroups";
import { tokens } from "./Tokens";
import { browserProfiles } from "./BrowserProfiles";
import { computerProfiles } from "./ComputerProfiles";
import { traces } from "./Traces";
import { branches } from "./Branches";
import { git } from "./Git";
import { gitPullRequests } from "./PullRequests";
import { gitIssues } from "./ForgeIssues";
import { turnChanges } from "./TurnChanges";
import { turns } from "./Turns";
import { versions } from "./Versions";
import { webhooks } from "./Webhooks";
import { workspace } from "./Workspace";
import { sessionFolders } from "./SessionFolders";

export { git, gitPullRequests, gitIssues, branches, admin, agents, approvals, client, commands, config, events, files, jobs, timers, issues, labels, milestones, pluginData, marketplace, mcp, memory, meta, modelCatalogue, models, notifications, operations, projects, prompts, userPrompts, systemPrompt, search, sessions, subscriptions, browserProfiles, computerProfiles, harnesses, speech, terminals, toolGroups, tokens, traces, turnChanges, turns, versions, webhooks, workspace, sessionFolders };
export { PLUGIN_DATA_API_BATCH_MAX, PLUGIN_DATA_SUBSCRIBE_INCLUDES, PLUGIN_DATA_SUBSCRIBE_OPS } from "./PluginData";
export { TOKENS_COUNT_MAX_CHARS, TOKENS_COUNT_MAX_TEXTS } from "./Tokens";
export { InboundHook, WebhookDelivery, WebhookDeliveryStatus, WebhookSubscription } from "./Webhooks";
export { automation };

export const DOMAINS = { timers, client, browser, computer, selfEdit, automation, meta, sessions, turns, turnChanges, branches, git, gitPullRequests, gitIssues, approvals, files, search, memory, models, modelCatalogue, operations, config, prompts, userPrompts, systemPrompt, commands, agents, versions, marketplace, mcp, toolGroups, tokens, browserProfiles, computerProfiles, traces, jobs, issues, labels, milestones, pluginData, terminals, speech, harnesses, projects, admin, subscriptions, events, notifications, webhooks, workspace, sessionFolders } as const;

export const METHODS = {
  ...timers,
  ...client,
  ...browser,
  ...computer,
  ...selfEdit,
  ...automation,
  ...meta,
  ...sessions,
  ...turns,
  ...turnChanges,
  ...branches,
  ...git,
  ...gitPullRequests,
  ...gitIssues,
  ...approvals,
  ...files,
  ...search,
  ...memory,
  ...models,
  ...modelCatalogue,
  ...operations,
  ...config,
  ...prompts,
  ...userPrompts,
  ...systemPrompt,
  ...commands,
  ...agents,
  ...versions,
  ...marketplace,
  ...mcp,
  ...toolGroups,
  ...tokens,
  ...browserProfiles,
  ...computerProfiles,
  ...traces,
  ...jobs,
  ...issues,
  ...labels,
  ...milestones,
  ...pluginData,
  ...terminals,
  ...speech,
  ...harnesses,
  ...projects,
  ...admin,
  ...subscriptions,
  ...events,
  ...notifications,
  ...webhooks,
  ...workspace,
  ...sessionFolders,
} as const;

export type Methods = typeof METHODS;
export type MethodName = keyof Methods;

export const METHOD_LIST: readonly MethodDef[] = Object.values(METHODS);

export const methodNames = (): readonly string[] => Object.keys(METHODS);

export function methodOf(name: string): MethodDef | undefined {
  return Object.hasOwn(METHODS, name) ? (METHODS as Record<string, MethodDef>)[name] : undefined;
}
export { GitTarget, GitFileChange, GitFileStatus, GitRepoStatus, GitStatusResult } from "./Git";
