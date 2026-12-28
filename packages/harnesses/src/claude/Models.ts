import { HarnessId, aiReasoningEffortFromStandard } from "@agent-harness/core/Authoring";
import { descriptorOf, type HarnessModelRow } from "../availability/Descriptors";
import { bunSpawn, DEFAULT_PROBE_TIMEOUT_MS, minimalEnv, resolveExecutable } from "../availability/Probe";

const requestId = "models";

/** Read the CLI's initialize reply, ignoring unrelated stream messages. */
export function parseClaudeModels(stdout: string): HarnessModelRow[] {
  const descriptor = descriptorOf(HarnessId.ClaudeCode);
  for (const line of stdout.split("\n")) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    const reply = message?.response;
    if (message?.type !== "control_response" || reply?.subtype !== "success" || reply.request_id !== requestId) continue;
    const models = reply.response?.models;
    if (!Array.isArray(models)) return [];
    const rows: HarnessModelRow[] = [];
    for (const item of models) {
      const id = item?.value;
      if (typeof id !== "string" || !id.trim() || rows.some(row => row.id === id)) continue;
      const name = typeof item.displayName === "string" ? item.displayName : id;
      const limits = descriptor.models.find(row => row.id === id)?.limits;
      const levels: unknown = item.supportedEffortLevels;
      const efforts = Array.isArray(levels) ? levels.filter((level): level is string => typeof level === "string").map(level => aiReasoningEffortFromStandard(level) ?? level) : [];
      rows.push({ id, name, ...(limits && { limits }), ...(efforts.length && { reasoning: { supportedEfforts: efforts } }) });
    }
    return rows;
  }
  return [];
}

/** Initialize only. No user prompt or generation is sent. */
export async function discoverClaudeModels(): Promise<HarnessModelRow[]> {
  const executable = resolveExecutable(descriptorOf(HarnessId.ClaudeCode), process.env.PATH ?? process.env.Path ?? "");
  if (!executable) return [];
  const env = minimalEnv(process.env);
  if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
  const request = { type: "control_request", request_id: requestId, request: { subtype: "initialize" } };
  const result = await bunSpawn([executable, "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "user"], {
    env, timeoutMs: DEFAULT_PROBE_TIMEOUT_MS, stdin: JSON.stringify(request) + "\n",
  });
  return result.timedOut ? [] : parseClaudeModels(result.stdout);
}
