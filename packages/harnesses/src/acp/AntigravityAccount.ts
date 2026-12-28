import { spawn } from "node:child_process";

import { AcpAgentMethod, AcpConnection, acpDuplexFromNodeStreams } from "@agent-harness/acp";
import { stopProcess } from "@agent-harness/agent/Authoring";
import { aiReasoningEffortFromStandard } from "@agent-harness/core/Authoring";
import { HarnessModelSource } from "../availability/Descriptors";
import type { HarnessModelRow } from "../availability/Descriptors";
import { harnessModelLimits } from "../availability/KnownModelLimits";
import { agentInitializeParams } from "./Dialect";
import { antigravityArgv } from "./AntigravityDialect";
import { antigravityRuntime, type AntigravityRuntime } from "./AntigravityRuntime";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {});

const DISCOVERY_TIMEOUT_MS = 20_000;

export function parseAntigravityModels(sessionResult: unknown): readonly HarnessModelRow[] {
  const session = row(sessionResult);
  const modelsObj = row(session.models);
  const available = Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels.map(row) : [];
  const currentModelId = typeof modelsObj.currentModelId === "string" ? modelsObj.currentModelId : null;

  const configOptions = Array.isArray(session.configOptions) ? session.configOptions.map(row) : [];
  const modelOption = configOptions.find((opt) => opt.id === "model" || opt.category === "model");
  const thoughtOption = configOptions.find((opt) => opt.id === "thought_level" || opt.category === "thought_level");

  const familyOptions = modelOption !== undefined && Array.isArray(modelOption.options) ? modelOption.options.map(row) : [];
  const currentFamily = typeof modelOption?.currentValue === "string" ? modelOption.currentValue : null;
  const currentThought = typeof thoughtOption?.currentValue === "string" ? thoughtOption.currentValue : null;
  const knownEfforts = thoughtOption !== undefined && Array.isArray(thoughtOption.options)
    ? thoughtOption.options.map((opt) => row(opt).value).filter((v): v is string => typeof v === "string" && v !== "")
    : ["low", "medium", "high", "xhigh"];

  const normalize = (effort: string): string => aiReasoningEffortFromStandard(effort) ?? effort;
const withLimits = (row: HarnessModelRow): HarnessModelRow => {
  const limits = harnessModelLimits(row.id, HarnessModelSource.Acp);
  return limits === undefined ? row : { ...row, limits };
};

  if (familyOptions.length > 0) {
    const out: HarnessModelRow[] = [];
    const seen = new Set<string>();
    for (const opt of familyOptions) {
      const id = typeof opt.value === "string" ? opt.value : null;
      if (id === null || id === "" || seen.has(id)) continue;
      seen.add(id);
      const name = typeof opt.name === "string" && opt.name !== "" ? opt.name : id;
      const prefix = `${id}-`;
      const variantEfforts: string[] = [];
      for (const item of available) {
        const mid = typeof item.modelId === "string" ? item.modelId : null;
        if (mid === null || !mid.startsWith(prefix)) continue;
        const suffix = mid.slice(prefix.length);
        if (knownEfforts.includes(suffix)) {
          const norm = normalize(suffix);
          if (!variantEfforts.includes(norm)) variantEfforts.push(norm);
        }
      }
      const order = knownEfforts.map(normalize);
      variantEfforts.sort((a, b) => {
        const ai = order.indexOf(a);
        const bi = order.indexOf(b);
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      });
      const defaultEffort = currentThought !== null && variantEfforts.includes(normalize(currentThought))
        ? normalize(currentThought)
        : variantEfforts[0];
      out.push(withLimits({
        id,
        name,
        default: currentFamily !== null ? id === currentFamily : currentModelId === id || (currentModelId !== null && currentModelId.startsWith(prefix)),
        ...(variantEfforts.length > 0 ? { reasoning: { supportedEfforts: variantEfforts, ...(defaultEffort === undefined ? {} : { defaultEffort }) } } : {}),
      }));
    }
    return out;
  }

  const out: HarnessModelRow[] = [];
  const seen = new Set<string>();
  for (const item of available) {
    const id = typeof item.modelId === "string" ? item.modelId : null;
    if (id === null || id === "" || seen.has(id)) continue;
    seen.add(id);
    const name = typeof item.name === "string" && item.name !== "" ? item.name : id;
    out.push(withLimits({ id, name, default: id === currentModelId }));
  }
  return out;
}

export async function discoverAntigravityModels(runtime: AntigravityRuntime = antigravityRuntime(), geminiDir?: string | null): Promise<readonly HarnessModelRow[]> {
  if (runtime.command === null || runtime.command[0] === undefined) return [];
  const child = spawn(runtime.command[0], [...runtime.command.slice(1), ...antigravityArgv(geminiDir)], {
    cwd: process.cwd(),
    env: { ...runtime.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  child.stderr.resume();
  const connection = new AcpConnection(acpDuplexFromNodeStreams(child.stdout, child.stdin));
  child.on("error", () => connection.close("Antigravity could not start"));
  child.on("exit", () => connection.close("Antigravity exited"));
  const timeout = setTimeout(() => connection.close("Antigravity discovery timed out"), DISCOVERY_TIMEOUT_MS);
  try {
    await connection.request(AcpAgentMethod.Initialize, agentInitializeParams());
    const session = await connection.request(AcpAgentMethod.SessionNew, { cwd: process.cwd(), mcpServers: [] });
    return parseAntigravityModels(session);
  } finally {
    clearTimeout(timeout);
    connection.close();
    await stopProcess(child, () => child.exitCode !== null || child.signalCode !== null);
  }
}

export type AntigravityAccountUsage = {
  readonly plan: string | null;
  readonly windows: readonly {
    readonly label: string;
    readonly usedPercent: number;
    readonly resetsAt: string | null;
  }[];
};

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  weekly: "7d",
  "5h": "5h",
};

function shortGroupName(name: string): string {
  const trimmed = name.trim();
  if (/^gemini\b/i.test(trimmed)) return "Gemini";
  if (/^claude\b/i.test(trimmed)) return "Claude/GPT";
  return trimmed;
}

export function parseAntigravityAccountUsage(value: unknown): AntigravityAccountUsage | null {
  const envelope = row(value);
  const command = row(envelope.command);
  const data = row(command.data);
  const groups = Array.isArray(data.groups) ? data.groups : null;
  if (groups === null) return null;

  const windows: AntigravityAccountUsage["windows"][number][] = [];
  for (const rawGroup of groups) {
    const group = row(rawGroup);
    const groupName = typeof group.name === "string" && group.name.trim() !== "" ? shortGroupName(group.name) : null;
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    for (const rawBucket of buckets) {
      const bucket = row(rawBucket);
      const remaining = bucket.remaining_fraction;
      if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) continue;
      const usedPercent = Math.min(100, Math.max(0, Math.round((1 - remaining) * 100)));
      const rawWindow = typeof bucket.window === "string" ? bucket.window : "";
      const windowLabel = WINDOW_LABELS[rawWindow] ?? (rawWindow || (typeof bucket.name === "string" ? bucket.name : "Limit"));
      const label = groupName === null ? windowLabel : `${groupName} ${windowLabel}`;
      const resetRaw = typeof bucket.reset_time === "string" && bucket.reset_time !== "" ? new Date(bucket.reset_time) : null;
      const resetsAt = resetRaw !== null && Number.isFinite(resetRaw.getTime()) ? resetRaw.toISOString() : null;
      windows.push({ label, usedPercent, resetsAt });
    }
  }
  const tier = row(data.tier);
  const plan = typeof tier.name === "string" && tier.name !== "" ? tier.name : typeof data.plan === "string" && data.plan !== "" ? data.plan : null;
  return { plan, windows };
}

export async function readAntigravityAccountUsage(runtime: AntigravityRuntime = antigravityRuntime()): Promise<AntigravityAccountUsage | null> {
  if (runtime.command === null || runtime.command[0] === undefined) return null;
  const child = spawn(runtime.command[0], [...runtime.command.slice(1), "usage", "--output-format", "json"], {
    env: { ...runtime.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Uint8Array) => {
    if (stdout.length < 512 * 1024) stdout += Buffer.from(chunk).toString("utf8");
  });
  child.stderr.resume();
  const timeout = setTimeout(() => {
    void stopProcess(child, () => child.exitCode !== null || child.signalCode !== null);
  }, DISCOVERY_TIMEOUT_MS);
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("exit", (exitCode) => resolve(exitCode));
    });
    if (code !== 0) return null;
    const line = stdout.trim().split(/\r?\n/).findLast((l) => l.trim().startsWith("{"));
    if (line === undefined) return null;
    return parseAntigravityAccountUsage(JSON.parse(line));
  } finally {
    clearTimeout(timeout);
    await stopProcess(child, () => child.exitCode !== null || child.signalCode !== null);
  }
}
