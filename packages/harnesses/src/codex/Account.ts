import { spawn } from "node:child_process";
import { AcpConnection, acpDuplexFromNodeStreams } from "@agent-harness/acp";
import { stopProcess } from "@agent-harness/agent";
import { aiReasoningEffortFromStandard } from "@agent-harness/core";
import type { HarnessModelRow } from "../availability/Descriptors";
import { CODEX_CLIENT, CodexMethod } from "./Protocol";
import { codexRuntime, type CodexRuntime } from "./Runtime";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => typeof value === "object" && value !== null ? value as Row : {};

/** Only account mode is inspected; account identifiers and credentials never leave this helper. */
export function hasChatGptAccount(value: unknown): boolean {
  return row(row(value).account).type === "chatgpt";
}

/** One bounded discovery process, owned and reaped here. No thread or model turn is started. */
async function withCodexAccount<T>(read: (connection: AcpConnection) => Promise<T>, runtime: CodexRuntime): Promise<T | null> {
  if (runtime.command === null || runtime.command[0] === undefined) return null;
  const child = spawn(runtime.command[0], [...runtime.command.slice(1), "app-server", "-c", "model_provider=openai"], { env: { ...runtime.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
  child.stderr.resume();
  const connection = new AcpConnection(acpDuplexFromNodeStreams(child.stdout, child.stdin), { omitJsonRpcHeader: true });
  child.on("error", () => connection.close("Codex could not start"));
  child.on("exit", () => connection.close("Codex exited"));
  const timeout = setTimeout(() => connection.close("Codex discovery timed out"), 20000);
  try {
    await connection.request(CodexMethod.Initialize, { clientInfo: CODEX_CLIENT, capabilities: { experimentalApi: false } });
    connection.notify(CodexMethod.Initialized, {});
    if (!hasChatGptAccount(await connection.request(CodexMethod.AccountRead, { refreshToken: false }))) return null;
    return await read(connection);
  } finally {
    clearTimeout(timeout);
    connection.close();
    await stopProcess(child, () => child.exitCode !== null || child.signalCode !== null);
  }
}

export async function discoverCodexModels(runtime: CodexRuntime = codexRuntime()): Promise<readonly HarnessModelRow[]> {
  return await withCodexAccount(async connection => {
    const models: HarnessModelRow[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    const cursors = new Set<string>();
    do {
      const page = row(await connection.request(CodexMethod.ModelList, { limit: 100, includeHidden: false, ...(cursor === null ? {} : { cursor }) }));
      for (const item of Array.isArray(page.data) ? page.data : []) {
        const model = row(item);
        const id = typeof model.model === "string" ? model.model : model.id;
        if (typeof id === "string" && model.hidden !== true && !seen.has(id)) {
          const listed = model.supportedReasoningEfforts;
          const normalize = (effort: string) => aiReasoningEffortFromStandard(effort) ?? effort;
          const reasoning = Array.isArray(listed) && listed.every(item => typeof row(item).reasoningEffort === "string")
            ? { supportedEfforts: [...new Set(listed.map(item => normalize(row(item).reasoningEffort as string)))], ...(typeof model.defaultReasoningEffort === "string" ? { defaultEffort: normalize(model.defaultReasoningEffort) } : {}) }
            : undefined;
          seen.add(id);
          models.push({ id, name: typeof model.displayName === "string" ? model.displayName : id, default: model.isDefault === true, ...(reasoning === undefined ? {} : { reasoning }) });
        }
      }
      const next = typeof page.nextCursor === "string" ? page.nextCursor : null;
      if (next !== null && cursors.has(next)) break;
      if (next !== null) cursors.add(next);
      cursor = next;
    } while (cursor !== null);
    return models;
  }, runtime) ?? [];
}

export type CodexAccountUsage = { readonly plan: string | null; readonly windows: readonly { readonly label: string; readonly usedPercent: number; readonly resetsAt: string | null }[] };

/** Preserve every reported rolling window; missing or malformed usage is never represented as zero. */
export function parseCodexAccountUsage(value: unknown): CodexAccountUsage {
  const response = row(value);
  const snapshots = row(response.rateLimitsByLimitId);
  const snapshot = row(snapshots.codex ?? response.rateLimits);
  const windows: CodexAccountUsage["windows"][number][] = [];
  for (const [key, fallback] of [["primary", "Primary"], ["secondary", "Secondary"]] as const) {
    const window = row(snapshot[key]);
    if (typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) continue;
    const minutes = window.windowDurationMins;
    const label = typeof minutes === "number" && minutes > 0 ? minutes >= 1440 ? `${minutes / 1440}d` : `${minutes / 60}h` : fallback;
    const reset = typeof window.resetsAt === "number" && Number.isFinite(window.resetsAt) ? new Date(window.resetsAt * 1000) : null;
    windows.push({ label, usedPercent: window.usedPercent, resetsAt: reset !== null && Number.isFinite(reset.getTime()) ? reset.toISOString() : null });
  }
  return { plan: typeof snapshot.planType === "string" ? snapshot.planType : null, windows };
}

/** Read the selected CLI account's limits without starting a thread or inference request. */
export async function readCodexAccountUsage(runtime: CodexRuntime = codexRuntime()): Promise<CodexAccountUsage | null> {
  return withCodexAccount(async connection => parseCodexAccountUsage(await connection.request(CodexMethod.AccountRateLimitsRead, {})), runtime);
}
