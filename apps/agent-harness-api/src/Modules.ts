import "@agent-harness/host/PluginBindings";
import * as auth from "@agent-harness/plugin-auth/Auth";
import * as clock from "@agent-harness/plugin-clock/System";
import * as clockManual from "@agent-harness/plugin-clock/Manual";
import * as commandsClient from "@agent-harness/plugin-commands/Client";
import * as commandsDebug from "@agent-harness/plugin-commands/Debug";
import * as commandsFiles from "@agent-harness/plugin-commands/Files";
import * as commandsMemory from "@agent-harness/plugin-commands/Memory";
import * as commandsModels from "@agent-harness/plugin-commands/Models";
import * as commandsSessions from "@agent-harness/plugin-commands/Sessions";
import * as commandsTurns from "@agent-harness/plugin-commands/Turns";
import * as harnessOwn from "@agent-harness/plugin-harnesses/AgentHarness";
import * as harnessClaudeCode from "@agent-harness/plugin-harnesses/ClaudeCode";
import * as harnessCodex from "@agent-harness/plugin-harnesses/Codex";
import * as harnessAntigravity from "@agent-harness/plugin-harnesses/Antigravity";
import * as harnessGrok from "@agent-harness/plugin-harnesses/Grok";
import * as harnessOpenCode from "@agent-harness/plugin-harnesses/OpenCode";
import * as harnessRouter from "@agent-harness/plugin-harnesses/Router";
import * as modelsCatalogue from "@agent-harness/plugin-models/Catalogue";
import * as modelsInline from "@agent-harness/plugin-models/Inline";
import * as modelsTools from "@agent-harness/plugin-models/Tools";
import * as projectsDetect from "@agent-harness/plugin-projects/Detect";
import * as providersAnthropic from "@agent-harness/plugin-providers/Anthropic";
import * as providersBedrock from "@agent-harness/plugin-providers/Bedrock";
import * as providersFake from "@agent-harness/plugin-providers/Fake";
import * as providersGoogle from "@agent-harness/plugin-providers/Google";
import * as providersLocal from "@agent-harness/plugin-providers/Local";
import * as providersOllama from "@agent-harness/plugin-providers/Ollama";
import * as providersOpenai from "@agent-harness/plugin-providers/Openai";
import * as providersOpenrouter from "@agent-harness/plugin-providers/Openrouter";
import * as providersStress from "@agent-harness/plugin-providers/Stress";
import * as providersStressDoor from "@agent-harness/plugin-providers/StressDoor";
import * as promptsDirectory from "@agent-harness/plugin-prompts/Directory";
import * as promptsTools from "@agent-harness/plugin-prompts/Tools";
import * as userPromptsDirectory from "@agent-harness/plugin-prompts/UserDirectory";
import * as userPromptsExamples from "@agent-harness/plugin-prompts/UserExamples";
import * as secretsDb from "@agent-harness/plugin-secrets/Db";
import * as secrets from "@agent-harness/plugin-secrets";
import * as seamAccess from "@agent-harness/plugin-seams/Access";
import * as seamEmbedding from "@agent-harness/plugin-seams/Embedding";
import * as seamExtractors from "@agent-harness/plugin-seams/Extractors";
import * as seamLocalTranscriber from "@agent-harness/plugin-seams/LocalTranscriber";
import * as seamFiles from "@agent-harness/plugin-seams/Files";
import * as seamScreen from "@agent-harness/plugin-seams/Screen";
import * as seamTenant from "@agent-harness/plugin-seams/Tenant";
import * as seamTraceStore from "@agent-harness/plugin-seams/TraceStore";
import * as marketplaceBundles from "@agent-harness/plugin-marketplace/Bundles";
import * as marketplaceService from "@agent-harness/plugin-marketplace/Marketplace";
import * as mcpServers from "@agent-harness/plugin-mcp/Servers";
import * as skillsDirectory from "@agent-harness/plugin-skills/Directory";
import * as skillsAuthored from "@agent-harness/plugin-skills/Authored";
import * as skillsInternal from "@agent-harness/plugin-skills/Internal";
import * as storage from "@agent-harness/plugin-storage/Storage";
import * as data from "@agent-harness/plugin-data/Data";
import * as notesData from "@agent-harness/plugin-notes-data/Notes";
import * as codeGraph from "@agent-harness/plugin-code-graph/CodeGraph";
import * as codeReview from "@agent-harness/plugin-code-review/CodeReview";
import * as council from "@agent-harness/plugin-council/Council";
import * as issueGate from "@agent-harness/plugin-issue-gate/IssueGate";
import * as taskBoard from "@agent-harness/plugin-task-board/TaskBoard";
import * as capabilitySample from "@agent-harness/plugin-capability-sample/Sample";
import * as capabilitySampleProbe from "@agent-harness/plugin-capability-sample/Probe";
import * as toolsBuiltin from "@agent-harness/plugin-tools/Builtin";
import * as toolsIssues from "@agent-harness/plugin-tools/Issues";
import * as toolsAgentTalk from "@agent-harness/plugin-tools/AgentTalk";
import * as toolsAssignments from "@agent-harness/plugin-tools/Assignments";
import * as toolsDelegateTalk from "@agent-harness/plugin-tools/DelegateTalk";
import * as toolsWorktrees from "@agent-harness/plugin-tools/Worktrees";
import * as toolsDelegates from "@agent-harness/plugin-tools/Delegates";
import * as toolsFiles from "@agent-harness/plugin-tools/Files";
import * as agentsDirectory from "@agent-harness/plugin-agents/Directory";
import * as scriptTools from "@agent-harness/plugin-script-tools/Tools";
import * as browserTools from "@agent-harness/plugin-browser-tools/Tools";
import * as computerTools from "@agent-harness/plugin-computer-tools/Tools";
import * as dictationPlugin from "@agent-harness/plugin-dictation/Dictation";
import * as computerUseDictation from "@agent-harness/plugin-computer-use-dictation/Bridge";
import * as uiDirectory from "@agent-harness/plugin-ui/Directory";
import * as uiPlugins from "@agent-harness/plugin-ui/Plugins";
import * as uiTools from "@agent-harness/plugin-ui/Tools";
import * as toolsLocal from "@agent-harness/plugin-tools/Local";
import * as toolsMemory from "@agent-harness/plugin-tools/Memory";
import * as toolsTimers from "@agent-harness/plugin-tools/Timers";
import * as toolsRuntime from "@agent-harness/plugin-tools/Runtime";
import * as traceArchive from "@agent-harness/plugin-trace/Archive";
import { WorkerId, findWorker } from "@agent-harness/core/Workers";
import type { HostExtractorsRow } from "@agent-harness/host";
import * as libsql from "storage-mikro-libsql";
import { LOCAL_MODULES } from "./LocalModules";

export const BUNDLED_MODULES: Readonly<Record<string, object>> = {
  "@agent-harness/plugin-auth/Auth": auth,
  "@agent-harness/plugin-clock/System": clock,
  "@agent-harness/plugin-clock/Manual": clockManual,
  "@agent-harness/plugin-commands/Client": commandsClient,
  "@agent-harness/plugin-commands/Debug": commandsDebug,
  "@agent-harness/plugin-commands/Files": commandsFiles,
  "@agent-harness/plugin-commands/Memory": commandsMemory,
  "@agent-harness/plugin-commands/Models": commandsModels,
  "@agent-harness/plugin-commands/Sessions": commandsSessions,
  "@agent-harness/plugin-commands/Turns": commandsTurns,
  "@agent-harness/plugin-harnesses/AgentHarness": harnessOwn,
  "@agent-harness/plugin-harnesses/ClaudeCode": harnessClaudeCode,
  "@agent-harness/plugin-harnesses/Codex": harnessCodex,
  "@agent-harness/plugin-harnesses/Antigravity": harnessAntigravity,
  "@agent-harness/plugin-harnesses/Grok": harnessGrok,
  "@agent-harness/plugin-harnesses/OpenCode": harnessOpenCode,
  "@agent-harness/plugin-harnesses/Router": harnessRouter,
  "@agent-harness/plugin-models/Catalogue": modelsCatalogue,
  "@agent-harness/plugin-models/Inline": modelsInline,
  "@agent-harness/plugin-models/Tools": modelsTools,
  "@agent-harness/plugin-projects/Detect": projectsDetect,
  "@agent-harness/plugin-providers/Anthropic": providersAnthropic,
  "@agent-harness/plugin-providers/Bedrock": providersBedrock,
  "@agent-harness/plugin-providers/Fake": providersFake,
  "@agent-harness/plugin-providers/Google": providersGoogle,
  "@agent-harness/plugin-providers/Local": providersLocal,
  "@agent-harness/plugin-providers/Ollama": providersOllama,
  "@agent-harness/plugin-providers/Openai": providersOpenai,
  "@agent-harness/plugin-providers/Openrouter": providersOpenrouter,
  "@agent-harness/plugin-providers/Stress": providersStress,
  "@agent-harness/plugin-providers/StressDoor": providersStressDoor,
  "@agent-harness/plugin-prompts/Directory": promptsDirectory,
  "@agent-harness/plugin-prompts/Tools": promptsTools,
  "@agent-harness/plugin-prompts/UserDirectory": userPromptsDirectory,
  "@agent-harness/plugin-prompts/UserExamples": userPromptsExamples,
  "@agent-harness/plugin-secrets/Db": secretsDb,
  "@agent-harness/plugin-secrets": secrets,
  "@agent-harness/plugin-seams/Access": seamAccess,
  "@agent-harness/plugin-seams/Embedding": seamEmbedding,
  "@agent-harness/plugin-seams/Extractors": seamExtractors,
  "@agent-harness/plugin-seams/Files": seamFiles,
  "@agent-harness/plugin-seams/LocalTranscriber": seamLocalTranscriber,
  "@agent-harness/plugin-seams/Screen": seamScreen,
  "@agent-harness/plugin-seams/Tenant": seamTenant,
  "@agent-harness/plugin-seams/TraceStore": seamTraceStore,
  "@agent-harness/plugin-marketplace/Bundles": marketplaceBundles,
  "@agent-harness/plugin-marketplace/Marketplace": marketplaceService,
  "@agent-harness/plugin-mcp/Servers": mcpServers,
  "@agent-harness/plugin-skills/Directory": skillsDirectory,
  "@agent-harness/plugin-skills/Authored": skillsAuthored,
  "@agent-harness/plugin-skills/Internal": skillsInternal,
  "@agent-harness/plugin-storage/Storage": storage,
  "@agent-harness/plugin-data/Data": data,
  "@agent-harness/plugin-notes-data/Notes": notesData,
  "@agent-harness/plugin-code-graph/CodeGraph": codeGraph,
  "@agent-harness/plugin-code-review/CodeReview": codeReview,
  "@agent-harness/plugin-council/Council": council,
  "@agent-harness/plugin-issue-gate/IssueGate": issueGate,
  "@agent-harness/plugin-task-board/TaskBoard": taskBoard,
  "@agent-harness/plugin-capability-sample/Sample": capabilitySample,
  "@agent-harness/plugin-capability-sample/Probe": capabilitySampleProbe,
  "@agent-harness/plugin-tools/Builtin": toolsBuiltin,
  "@agent-harness/plugin-tools/Issues": toolsIssues,
  "@agent-harness/plugin-tools/AgentTalk": toolsAgentTalk,
  "@agent-harness/plugin-tools/Assignments": toolsAssignments,
  "@agent-harness/plugin-tools/DelegateTalk": toolsDelegateTalk,
  "@agent-harness/plugin-tools/Worktrees": toolsWorktrees,
  "@agent-harness/plugin-tools/Delegates": toolsDelegates,
  "@agent-harness/plugin-tools/Files": toolsFiles,
  "@agent-harness/plugin-agents/Directory": agentsDirectory,
  "@agent-harness/plugin-script-tools/Tools": scriptTools,
  "@agent-harness/plugin-browser-tools/Tools": browserTools,
  "@agent-harness/plugin-computer-tools/Tools": computerTools,
  "@agent-harness/plugin-dictation/Dictation": dictationPlugin,
  "@agent-harness/plugin-computer-use-dictation/Bridge": computerUseDictation,
  "@agent-harness/plugin-ui/Directory": uiDirectory,
  "@agent-harness/plugin-ui/Plugins": uiPlugins,
  "@agent-harness/plugin-ui/Tools": uiTools,
  "@agent-harness/plugin-tools/Local": toolsLocal,
  "@agent-harness/plugin-tools/Memory": toolsMemory,
  "@agent-harness/plugin-tools/Timers": toolsTimers,
  "@agent-harness/plugin-tools/Runtime": toolsRuntime,
  "@agent-harness/plugin-trace/Archive": traceArchive,
  "storage-mikro-libsql": libsql,
  ...LOCAL_MODULES,
};

export function isCompiled(url: string = import.meta.url): boolean {
  return /[$]bunfs|~BUN|%7EBUN/i.test(url);
}

export function bundledOptions(): { readonly modules: Readonly<Record<string, object>>; readonly extractors?: HostExtractorsRow } {
  const worker = findWorker(WorkerId.Extractor, import.meta.url);
  if (worker === null) {
    return { modules: BUNDLED_MODULES };
  }
  return { modules: BUNDLED_MODULES, extractors: { defaults: true, workerUrl: worker } };
}
