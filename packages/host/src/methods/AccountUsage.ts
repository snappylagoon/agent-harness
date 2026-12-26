import type { AiProvider } from "@agent-harness/core";
import { readAntigravityAccountUsage, readClaudeAccountUsage, probeCodexQuota, type CodexRuntime } from "@agent-harness/harnesses";
import { AccountUsageKind, UsageAccountId, type AccountUsageRow } from "@agent-harness/protocol";

import { CodexQuotaState } from "./CodexQuota";

type Row = Record<string, unknown>;
const object = (value: unknown): Row => typeof value === "object" && value !== null ? value as Row : {};
const decimal = (value: unknown): string | null => ((typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value)) || typeof value === "number") && Number.isFinite(Number(value)) ? String(value) : null;

export function deepSeekBalances(value: unknown): Extract<AccountUsageRow, { state: typeof AccountUsageKind.Balance }>["balances"] {
  const rows = object(value).balance_infos;
  const balances = (Array.isArray(rows) ? rows : []).flatMap(item => {
    const row = object(item);
    const remaining = decimal(row.total_balance);
    return remaining !== null && typeof row.currency === "string" ? [{ currency: row.currency, remaining, label: "Balance" }] : [];
  });
  if (balances.length === 0) throw new Error("Balance data was not returned");
  return balances;
}

export function openRouterBalance(credits: unknown, key: unknown): Pick<Extract<AccountUsageRow, { state: typeof AccountUsageKind.Balance }>, "balances" | "spent" | "note"> {
  const account = object(object(credits).data);
  const details = object(object(key).data);
  const total = decimal(account.total_credits), used = decimal(account.total_usage);
  const remaining = decimal(details.limit_remaining), spent = decimal(details.usage);
  const balances = total !== null && used !== null ? [{ currency: "USD", remaining: String(Number(total) - Number(used)), label: "Account balance" }] : remaining === null ? [] : [{ currency: "USD", remaining, label: "Key allowance remaining" }];
  if (balances.length === 0 && spent === null) throw new Error("Usage data was not returned");
  return { balances, spent, note: total === null || used === null ? "Account balance unavailable with this key; showing key usage." : null };
}

export type AccountUsageDependencies = {
  readonly providers?: () => readonly Pick<AiProvider, "id" | "enabled" | "connection" | "credentialRef">[] | undefined;
  readonly resolveSecret?: (reference: string) => Promise<string>;
  readonly env?: Readonly<Record<string, string | undefined>>; readonly fetch?: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => ReturnType<typeof fetch>; readonly codex?: typeof probeCodexQuota; readonly codexRuntime?: CodexRuntime; readonly codexChanged?: () => void; readonly antigravity?: typeof readAntigravityAccountUsage; readonly claude?: typeof readClaudeAccountUsage; readonly now?: () => number };
const CachePhase = { Empty: "empty", Loading: "loading", Ready: "ready" } as const;
type Snapshot = { readonly accounts: readonly AccountUsageRow[] };
type Cache = { readonly phase: typeof CachePhase.Empty } | { readonly phase: typeof CachePhase.Loading; readonly request: Promise<Snapshot> } | { readonly phase: typeof CachePhase.Ready; readonly expiresAt: number; readonly value: Snapshot };

export class AccountUsageState {
  #cache: Cache = { phase: CachePhase.Empty };
  readonly codex: CodexQuotaState;

  constructor(private readonly dependencies: AccountUsageDependencies = {}) {
    const runtime = dependencies.codexRuntime;
    this.codex = new CodexQuotaState(runtime === undefined ? undefined : () => runtime, dependencies.codex, dependencies.now, dependencies.codexChanged);
  }

  async read(refresh = false): Promise<Snapshot> {
    const [other] = await Promise.all([this.#readOtherAccounts(refresh), this.codex.read(refresh)]);
    return { accounts: [this.codex.current(), ...other.accounts] };
  }

  #readOtherAccounts(refresh: boolean): Promise<Snapshot> {
    if (this.#cache.phase === CachePhase.Loading) return this.#cache.request;
    const now = this.dependencies.now ?? Date.now;
    if (!refresh && this.#cache.phase === CachePhase.Ready && this.#cache.expiresAt > now()) return Promise.resolve(this.#cache.value);
    const request = this.#read().then(value => {
      this.#cache = { phase: CachePhase.Ready, value, expiresAt: now() + 60_000 };
      return value;
    }, error => { this.#cache = { phase: CachePhase.Empty }; throw error; });
    this.#cache = { phase: CachePhase.Loading, request };
    return request;
  }

  async #read(): Promise<Snapshot> {
    const providers = this.dependencies.providers?.();
    const checkedAt = new Date((this.dependencies.now ?? Date.now)()).toISOString();
    const unavailable = (id: UsageAccountId, name: string, reason: string): AccountUsageRow => ({ id, name, checkedAt, state: AccountUsageKind.Unavailable, reason });
    const get = async (url: string, key: string): Promise<unknown> => {
      const response = await (this.dependencies.fetch ?? fetch)(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000), redirect: "error" });
      if (!response.ok) throw new Error(`Account request failed (HTTP ${response.status})`);
      return response.json();
    };
    const provider = async (id: typeof UsageAccountId.DeepSeek | typeof UsageAccountId.OpenRouter, name: string, variable: string): Promise<AccountUsageRow> => {
      const row = providers?.find(item => item.id === id);
      const origin = id === UsageAccountId.DeepSeek ? "https://api.deepseek.com" : "https://openrouter.ai";
      if (providers !== undefined) {
        if (!row?.enabled) return unavailable(id, name, "Provider is absent or disabled in Settings > Models > Providers.");
        const base = row.connection["base_url"];
        if (typeof base !== "string" || !(base === origin || base.startsWith(origin + "/"))) {
          return unavailable(id, name, "Balance checks require the official provider endpoint.");
        }
      }
      const reference = row === undefined ? `secret:env:${variable}` : row.credentialRef;
      if (!reference) return unavailable(id, name, "Assign a credential in Settings > Models > Providers.");
      let key: string | undefined;
      try {
        key = this.dependencies.resolveSecret
          ? (await this.dependencies.resolveSecret(reference)).trim()
          : (this.dependencies.env ?? process.env)[variable]?.trim();
      } catch { key = undefined; }
      if (!key) return unavailable(id, name, "The configured credential is unavailable. Check the secret store or host environment, then refresh.");
      try {
        if (id === UsageAccountId.DeepSeek) return { id, name, checkedAt, state: AccountUsageKind.Balance, balances: deepSeekBalances(await get("https://api.deepseek.com/user/balance", key)), spent: null, note: null };
        const [credits, details] = await Promise.allSettled([get("https://openrouter.ai/api/v1/credits", key), get("https://openrouter.ai/api/v1/key", key)]);
        return { id, name, checkedAt, state: AccountUsageKind.Balance, ...openRouterBalance(credits.status === "fulfilled" ? credits.value : null, details.status === "fulfilled" ? details.value : null) };
      } catch { return unavailable(id, name, "Could not read account usage. Check the configured key and connection, then try Refresh."); }
    };
    const antigravity = async (): Promise<AccountUsageRow> => {
      try {
        const usage = await (this.dependencies.antigravity ?? readAntigravityAccountUsage)();
        if (usage === null) return unavailable(UsageAccountId.Antigravity, "Antigravity", "Sign in to Antigravity under Settings > Harnesses.");
        if (usage.windows.length === 0) return unavailable(UsageAccountId.Antigravity, "Antigravity", "This account did not report quota windows.");
        return { id: UsageAccountId.Antigravity, name: "Antigravity", checkedAt, state: AccountUsageKind.Limits, ...usage };
      } catch { return unavailable(UsageAccountId.Antigravity, "Antigravity", "Could not read Antigravity limits. Check the CLI login and try Refresh."); }
    };
    const claude = async (): Promise<AccountUsageRow> => {
      try {
        const usage = await (this.dependencies.claude ?? readClaudeAccountUsage)();
        if (usage === null) return unavailable(UsageAccountId.ClaudeCode, "Claude Code", "Sign in to Claude Code with a Claude subscription (run `claude login`).");
        if (usage.windows.length === 0) return unavailable(UsageAccountId.ClaudeCode, "Claude Code", "This account did not report subscription windows.");
        return { id: UsageAccountId.ClaudeCode, name: "Claude Code", checkedAt, state: AccountUsageKind.Limits, ...usage };
      } catch { return unavailable(UsageAccountId.ClaudeCode, "Claude Code", "Could not read Claude Code limits. Run `claude login` if the session expired, then try Refresh."); }
    };
    const accounts = await Promise.all([antigravity(), provider(UsageAccountId.DeepSeek, "DeepSeek", "DEEPSEEK_API_KEY"), provider(UsageAccountId.OpenRouter, "OpenRouter", "OPENROUTER_API_KEY"), claude()]);
    accounts.push(...([[UsageAccountId.Grok, "Grok"]] as const).map(([id, name]) => unavailable(id, name, "Account usage is not available through this harness integration.")));
    return { accounts };
  }
}
