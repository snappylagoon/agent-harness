// The rows of config/plugins.consumer.yaml with the database in a data folder: what the sidecar runs when no plugins file is named.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { BuiltinTool, DEFAULT_BUILTIN_TOOLS } from "@agent-harness/agent";

const slash = (path: string): string => path.replaceAll("\\", "/");

/** The rows of config/plugins.consumer.yaml with the database in the data folder. A test keeps the two in step. */
export function consumerRows(dataDir: string | undefined): readonly Record<string, unknown>[] {
  const data = resolve(dataDir ?? "data");
  mkdirSync(data, { recursive: true });
  return [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash(join(data, "agent.db"))}` } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    {
      id: "fake",
      module: "@agent-harness/plugin-providers/Fake",
      options: { embedModel: "embed", cycle: false, replies: [{ tools: [{ name: "current_time", input: {} }] }, "The time was read.", "Second turn answer about pelicans."] },
    },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    { id: "projects", module: "@agent-harness/plugin-projects/Detect" },
    { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: data, tools: [BuiltinTool.CurrentTime, ...DEFAULT_BUILTIN_TOOLS] } },
    { id: "issues", module: "@agent-harness/plugin-tools/Issues" },
    { id: "issue-gate", module: "@agent-harness/plugin-issue-gate/IssueGate" },
    { id: "delegate-talk", module: "@agent-harness/plugin-tools/DelegateTalk" },
    { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true } },
    { id: "browser-tools", module: "@agent-harness/plugin-browser-tools/Tools" },
  ];
}

