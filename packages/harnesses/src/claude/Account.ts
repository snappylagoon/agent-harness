import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => typeof value === "object" && value !== null ? value as Row : {};

export type ClaudeAccountUsage = { readonly plan: string | null; readonly windows: readonly { readonly label: string; readonly usedPercent: number; readonly resetsAt: string | null }[] };
export type ClaudeAccountUsageOptions = { readonly credentialsPath?: string; readonly fetch?: typeof globalThis.fetch; readonly now?: () => number };

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const WINDOWS = [["five_hour", "5h"], ["seven_day", "7d"], ["seven_day_opus", "Opus 7d"], ["seven_day_sonnet", "Sonnet 7d"]] as const;

function money(value: unknown): { readonly amount: number; readonly text: string } | null {
  const { amount_minor: minor, currency, exponent } = row(value);
  if (typeof minor !== "number" || !Number.isFinite(minor) || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  if (typeof exponent !== "number" || !Number.isInteger(exponent) || exponent < 0 || exponent > 6) return null;
  const amount = minor / 10 ** exponent;
  return { amount, text: new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount) };
}

/** Plans billed by spend report no time windows, only a monthly spend limit. */
function spendWindow(value: unknown): ClaudeAccountUsage["windows"][number] | null {
  const spend = row(value);
  const used = money(spend.used);
  const limit = money(spend.limit);
  if (spend.enabled !== true || used === null || limit === null || used.amount < 0 || limit.amount <= 0) return null;
  return { label: `Monthly spend ${used.text} of ${limit.text}`, usedPercent: Math.min(100, Math.round(used.amount / limit.amount * 100)), resetsAt: null };
}

/** Reads the 5h/7d utilization windows from the endpoint the Claude Code CLI itself uses for /usage. */
export function parseClaudeAccountUsage(value: unknown, plan: string | null = null): ClaudeAccountUsage {
  const response = row(value);
  const windows: ClaudeAccountUsage["windows"][number][] = [];
  for (const [key, label] of WINDOWS) {
    const window = row(response[key]);
    const used = window.utilization;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) continue;
    const reset = typeof window.resets_at === "string" ? new Date(window.resets_at) : null;
    windows.push({ label, usedPercent: used, resetsAt: reset !== null && Number.isFinite(reset.getTime()) ? reset.toISOString() : null });
  }
  const spend = spendWindow(response.spend);
  // First, so that the indicator (the last window) stays on a time window when the plan has one.
  if (spend !== null) windows.unshift(spend);
  return { plan, windows };
}

/** Returns null when Claude Code is not signed in with a subscription (claude.ai) login. */
export async function readClaudeAccountUsage(options: ClaudeAccountUsageOptions = {}): Promise<ClaudeAccountUsage | null> {
  let credentials: Row;
  try { credentials = row(row(JSON.parse(await readFile(options.credentialsPath ?? join(homedir(), ".claude", ".credentials.json"), "utf8"))).claudeAiOauth); }
  catch { return null; }
  const token = credentials.accessToken;
  if (typeof token !== "string" || token === "") return null;
  if (typeof credentials.expiresAt === "number" && credentials.expiresAt <= (options.now ?? Date.now)()) throw new Error("Claude Code login has expired");
  const response = await (options.fetch ?? fetch)(USAGE_URL, { headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" }, signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!response.ok) throw new Error(`Account request failed (HTTP ${response.status})`);
  return parseClaudeAccountUsage(await response.json(), typeof credentials.subscriptionType === "string" ? credentials.subscriptionType : null);
}
