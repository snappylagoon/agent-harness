import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AccountUsageKind, UsageAccountId, type AccountUsageRow } from "@agent-harness/protocol";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { navigate } from "../../router/Router";
import { AiIcon } from "../models/AiIcon";

export const usageMoney = (value: string, currency: string): string => `${currency === "USD" ? "$" : currency === "CNY" ? "¥" : `${currency} `}${Number(value).toFixed(2)}`;
export function usageReset(value: string | null, now = Date.now()): string {
  if (value === null) return "Reset time unavailable";
  const hours = Math.max(0, Math.ceil((Date.parse(value) - now) / 3_600_000));
  return hours === 0 ? "Reset due" : hours >= 24 ? `Resets in ${Math.floor(hours / 24)}d ${hours % 24}h` : `Resets in ${hours}h`;
}
const iconProvider = (id: AccountUsageRow["id"]) => id === UsageAccountId.Codex ? "openai" : id === UsageAccountId.ClaudeCode ? "anthropic" : id === UsageAccountId.Grok ? "xai" : id === UsageAccountId.Antigravity ? "google" : id;

function useAccountUsage() {
  const client = useClient();
  const queries = useQueryClient();
  const query = useQuery({ queryKey: keys.usage.accounts, queryFn: () => client.usage.accounts({}), staleTime: 60_000, retry: false });
  const refresh = useMutation({ mutationFn: async () => {
    await queries.cancelQueries({ queryKey: keys.usage.accounts, exact: true });
    const data = await client.usage.accounts({ refresh: true });
    queries.setQueryData(keys.usage.accounts, data);
  } });
  return { query, refresh };
}

function AccountRows({ accounts }: { accounts: readonly AccountUsageRow[] }) {
  return <ul aria-label="Account usage" className="divide-y">
    {accounts.map(account => <li key={account.id} className="flex gap-3 py-3" data-account={account.id}>
      <AiIcon provider={iconProvider(account.id)} className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2"><span className="font-medium">{account.name}</span>{account.state === AccountUsageKind.Limits && account.plan !== null ? <span className="truncate text-xs text-muted-foreground">{account.plan}</span> : null}</div>
        {account.state === AccountUsageKind.Unavailable ? <p className="mt-1 text-xs text-muted-foreground">{account.reason}</p> : account.state === AccountUsageKind.Limits ? <div className="mt-2 space-y-2">
          {account.windows.map((window, index) => <div key={`${window.label}-${index}`}>
            <div className="mb-1 flex justify-between gap-2 text-xs text-muted-foreground"><span>{window.label} · {window.usedPercent}% used</span><span>{usageReset(window.resetsAt)}</span></div>
            <Progress value={window.usedPercent} aria-label={`${account.name} ${window.label} usage`} />
          </div>)}
        </div> : <div className="mt-1 space-y-1">
          {account.balances.map(balance => <div key={`${balance.currency}-${balance.label}`} className="flex justify-between gap-2 text-sm"><span className="text-muted-foreground">{balance.label}</span><span className="tabular-nums">{usageMoney(balance.remaining, balance.currency)}</span></div>)}
          {account.spent === null ? null : <p className="text-xs text-muted-foreground">Key spend: {usageMoney(account.spent, "USD")}</p>}
          {account.note === null ? null : <p className="text-xs text-muted-foreground">{account.note}</p>}
        </div>}
        <p className="mt-1 text-[10px] text-muted-foreground" title={account.checkedAt}>Checked {new Date(account.checkedAt).toLocaleTimeString()}</p>
      </div>
    </li>)}
  </ul>;
}

export function AccountUsagePanel() {
  const { query, refresh } = useAccountUsage();
  return <section aria-label="Account usage and balances" data-slot="account-usage-panel">
    <div className="flex items-center justify-between gap-3 border-b pb-2"><h3 className="text-sm font-medium">Usage <span className="font-normal text-muted-foreground">· all accounts</span></h3><Button variant="ghost" size="icon-sm" aria-label="Refresh account usage" disabled={query.isFetching || refresh.isPending} onClick={() => refresh.mutate()}><RefreshCwIcon className={query.isFetching || refresh.isPending ? "animate-spin" : ""} /></Button></div>
    {query.isPending ? <p role="status" className="py-3 text-sm text-muted-foreground">Reading account usage…</p> : query.isError ? <p role="alert" className="py-3 text-sm text-muted-foreground">Could not read account usage. Try Refresh.</p> : <AccountRows accounts={query.data.accounts} />}
    {refresh.isError ? <p role="alert" className="text-xs text-destructive">Refresh failed. Showing the previous snapshot.</p> : null}
    <div className="flex flex-col items-start gap-1 border-t pt-2"><Button variant="ghost" className="w-full justify-start" onClick={() => navigate("/models")}>Usage details and history</Button><Button variant="ghost" className="w-full justify-start" onClick={() => navigate("/settings?tab=harnesses")}>Manage harness accounts…</Button></div>
  </section>;
}

export function AccountUsageButton() {
  const { query } = useAccountUsage();
  const visible = query.data?.accounts.filter(account => account.state !== AccountUsageKind.Unavailable) ?? [];
  return <Popover>
    <PopoverTrigger render={<Button variant="ghost" className="h-(--chrome-control-height) w-full min-w-0 justify-start gap-2 px-2 text-xs" aria-label="Account usage and balances" />}>
      <span className="shrink-0 text-muted-foreground">Used</span>
      <span className="flex min-w-0 items-center gap-3 overflow-hidden">
        {visible.length === 0 ? <span className="truncate text-muted-foreground">{query.isPending ? "Loading usage…" : "View accounts"}</span> : visible.map(account => <span key={account.id} className="flex shrink-0 items-center gap-1.5"><AiIcon provider={iconProvider(account.id)} className="size-4" />{account.state === AccountUsageKind.Limits ? `${account.windows.at(-1)?.usedPercent ?? "—"}%` : account.state === AccountUsageKind.Balance && account.balances[0] !== undefined ? usageMoney(account.balances[0].remaining, account.balances[0].currency) : "View usage"}</span>)}
      </span>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" aria-label="Account usage" className="max-h-[min(42rem,calc(100vh-3rem))] w-[25rem] max-w-[calc(100vw-2rem)] overflow-y-auto p-4"><AccountUsagePanel /></PopoverContent>
  </Popover>;
}
