/** Account snapshots are separate from this app's session usage ledger. */
export const AccountUsageKind = { Limits: "limits", Balance: "balance", Unavailable: "unavailable" } as const;
export const UsageAccountId = { Codex: "codex", DeepSeek: "deepseek", OpenRouter: "openrouter", ClaudeCode: "claude_code", Grok: "grok", Antigravity: "antigravity" } as const;
export type UsageAccountId = (typeof UsageAccountId)[keyof typeof UsageAccountId];
export type AccountUsageWindow = { readonly label: string; readonly usedPercent: number; readonly resetsAt: string | null };
type Account = { readonly id: UsageAccountId; readonly name: string; readonly checkedAt: string };
export type AccountUsageRow = Account & (
  | { readonly state: typeof AccountUsageKind.Limits; readonly plan: string | null; readonly windows: readonly AccountUsageWindow[] }
  | { readonly state: typeof AccountUsageKind.Balance; readonly balances: readonly { readonly currency: string; readonly remaining: string; readonly label: string }[]; readonly spent: string | null; readonly note: string | null }
  | { readonly state: typeof AccountUsageKind.Unavailable; readonly reason: string }
);
