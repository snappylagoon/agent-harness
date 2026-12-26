export const AccountUsageKind = { Limits: "limits", Balance: "balance", Unavailable: "unavailable" } as const;
export const UsageAccountId = { Codex: "codex", DeepSeek: "deepseek", OpenRouter: "openrouter", ClaudeCode: "claude_code", Grok: "grok", Antigravity: "antigravity" } as const;
export type UsageAccountId = (typeof UsageAccountId)[keyof typeof UsageAccountId];
export type AccountUsageWindow = { readonly label: string; readonly usedPercent: number; readonly resetsAt: string | null };
type LimitDetails = { readonly plan: string | null; readonly stale?: boolean | undefined; readonly windows: readonly AccountUsageWindow[] };
type BalanceNotes = { readonly spent: string | null; readonly note: string | null };
type Account = { readonly id: UsageAccountId; readonly name: string; readonly checkedAt: string };
export type AccountUsageRow = Account & (
  | { readonly state: typeof AccountUsageKind.Limits } & LimitDetails
  | { readonly state: typeof AccountUsageKind.Balance; readonly balances: readonly { readonly currency: string; readonly remaining: string; readonly label: string }[] } & BalanceNotes
  | { readonly state: typeof AccountUsageKind.Unavailable; readonly reason: string }
);
