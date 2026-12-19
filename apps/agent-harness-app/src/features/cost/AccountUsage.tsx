import { useEffect, useId, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AccountUsageKind, UsageAccountId, type AccountUsageRow } from "@agent-harness/protocol";
import { GripVerticalIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useFadeScroll } from "../../lib/useFadeScroll";
import { sidewaysDelta } from "../../lib/HorizontalScroll";
import { navigate } from "../../router/Router";
import { AiIcon } from "../models/AiIcon";
import { iconOf } from "../models/AiIcons";
import { Tip } from "../sidebar/Tip";
import { OrderEvent, OrderPhase, reconcileAccountOrder } from "./AccountOrder";
import { useAccountOrder } from "./AccountOrderState";
import "./AccountUsage.css";

export const usageMoney = (value: string, currency: string): string => `${currency === "USD" ? "$" : currency === "CNY" ? "¥" : `${currency} `}${Number(value).toFixed(2)}`;
export function usageReset(value: string | null, now = Date.now()): string {
  if (value === null) return "Reset time unavailable";
  const hours = Math.max(0, Math.ceil((Date.parse(value) - now) / 3_600_000));
  return hours === 0 ? "Reset due" : hours >= 24 ? `Resets in ${Math.floor(hours / 24)}d ${hours % 24}h` : `Resets in ${hours}h`;
}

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

function indicatorWindow(account: Extract<AccountUsageRow, { state: typeof AccountUsageKind.Limits }>) {
  return account.id === UsageAccountId.Antigravity
    ? account.windows.find(window => window.label === "Gemini 5h")
      ?? account.windows.find(window => window.label === "Gemini 7d")
      ?? account.windows[0]
    : account.windows.at(-1);
}

function orderedAccounts(accounts: readonly AccountUsageRow[], order: readonly string[]): AccountUsageRow[] {
  const byId = new Map<string, AccountUsageRow>(accounts.map(account => [account.id, account]));
  return reconcileAccountOrder(order, accounts.map(account => account.id)).map(id => byId.get(id)!);
}

function AccountRows({ accounts }: { accounts: readonly AccountUsageRow[] }) {
  const { state, dispatch } = useAccountOrder(accounts);
  const list = useRef<HTMLUListElement>(null);
  const helpId = useId();
  useEffect(() => () => dispatch({ kind: OrderEvent.Cancel, pointerId: null }), [dispatch]);
  const ordered = orderedAccounts(accounts, state.order);
  const dragging = state.kind === OrderPhase.Dragging;
  return <>
  <p id={helpId} className="sr-only">Drag a handle to reorder accounts. Use Up, Down, Home or End on a handle. Escape cancels a drag.</p>
  <ul ref={list} aria-label="Account usage" className="divide-y"
    onPointerMove={event => {
      if (state.kind !== OrderPhase.Dragging || event.pointerId !== state.pointerId) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-account]');
      if (target !== null && target !== undefined && list.current?.contains(target)) dispatch({ kind: OrderEvent.Over, id: target.dataset.account!, pointerId: event.pointerId });
      // Continue across rows beyond the scroll viewport while the pointer is near its edge.
      const viewport = list.current?.parentElement;
      if (viewport !== null && viewport !== undefined) {
        const bounds = viewport.getBoundingClientRect();
        if (event.clientY < bounds.top + 32) viewport.scrollTop -= 24;
        else if (event.clientY > bounds.bottom - 32) viewport.scrollTop += 24;
      }
    }}
    onPointerUp={event => dispatch({ kind: OrderEvent.Drop, pointerId: event.pointerId })}
    onPointerCancel={event => dispatch({ kind: OrderEvent.Cancel, pointerId: event.pointerId })}
    onLostPointerCapture={event => dispatch({ kind: OrderEvent.Cancel, pointerId: event.pointerId })}
    onKeyDown={event => { if (event.key === "Escape" && dragging) { event.preventDefault(); event.stopPropagation(); dispatch({ kind: OrderEvent.Cancel, pointerId: null }); } }}>
    {ordered.map((account, index) => <li key={account.id} className="flex gap-2 py-3" data-account={account.id} data-dragging={dragging && state.id === account.id ? "" : undefined} style={{ opacity: dragging && state.id === account.id ? 0.6 : 1 }}>
      <Tip label={`Reorder ${account.name}`}><Button variant="ghost" size="icon-sm" data-slot="account-usage-handle" aria-label={`Reorder ${account.name}`} aria-describedby={helpId}
        onPointerDown={event => { if (event.button !== 0 || state.kind !== OrderPhase.Idle) return; event.preventDefault(); event.currentTarget.focus(); list.current?.setPointerCapture(event.pointerId); dispatch({ kind: OrderEvent.Start, id: account.id, pointerId: event.pointerId }); }}
        onKeyDown={event => {
          const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : event.key === "Home" ? 0 : event.key === "End" ? ordered.length - 1 : null;
          if (to !== null) { event.preventDefault(); dispatch({ kind: OrderEvent.Move, id: account.id, to }); }
        }}><GripVerticalIcon className="text-muted-foreground" /></Button></Tip>
      <AiIcon {...iconOf({ providerId: account.id }, account.id)} className="mt-0.5 size-5 shrink-0" />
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
  </ul>
  <span role="status" className="sr-only">{dragging ? `Moving ${accounts.find(account => account.id === state.id)?.name ?? "account"}` : ""}</span>
  </>;
}

export function AccountUsagePanel() {
  const { query, refresh } = useAccountUsage();
  return <section aria-label="Account usage and balances" data-slot="account-usage-panel">
    <header data-slot="account-usage-header" className="flex shrink-0 items-center justify-between gap-3 border-b px-3"><h3 className="truncate text-sm font-medium">Usage <span className="font-normal text-muted-foreground">· all accounts</span></h3><Tip label="Refresh account usage"><Button variant="ghost" size="icon-sm" aria-label="Refresh account usage" disabled={query.isFetching || refresh.isPending} onClick={() => refresh.mutate()}><RefreshCwIcon className={query.isFetching || refresh.isPending ? "animate-spin" : ""} /></Button></Tip></header>
    <div data-slot="account-usage-content" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
      {query.isPending ? <p role="status" className="py-3 text-sm text-muted-foreground">Reading account usage…</p> : query.isError ? <p role="alert" className="py-3 text-sm text-muted-foreground">Could not read account usage. Try Refresh.</p> : <AccountRows accounts={query.data.accounts} />}
      {refresh.isError ? <p role="alert" className="pb-2 text-xs text-destructive">Refresh failed. Showing the previous snapshot.</p> : null}
    </div>
    <footer data-slot="account-usage-footer" className="border-t"><Button variant="ghost" onClick={() => navigate("/models")}>Usage details and history</Button><Button variant="ghost" onClick={() => navigate("/settings?tab=harnesses")}>Manage harness accounts…</Button></footer>
  </section>;
}

export function AccountUsageButton() {
  const { query } = useAccountUsage();
  const strip = useRef<HTMLSpanElement>(null);
  const scroll = useFadeScroll<HTMLSpanElement>({ axis: "x", gutter: "auto", ref: strip });
  useEffect(() => {
    const node = strip.current;
    if (node === null) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey) return;
      const delta = sidewaysDelta(event, node);
      if (delta !== null) {
        event.preventDefault();
        node.scrollLeft += delta;
      }
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);
  const { state } = useAccountOrder(query.data?.accounts);
  const visible = orderedAccounts(query.data?.accounts ?? [], state.order).filter(account => account.state !== AccountUsageKind.Unavailable);
  return <Popover>
    <PopoverTrigger render={<Button variant="ghost" className="h-(--chrome-control-height) w-full min-w-0 justify-start gap-2 px-2 text-xs" aria-label="Account usage and balances" />}>
      <span ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} {...scroll.attributes} data-slot="account-usage-strip" className="flex min-w-0 flex-1 items-center gap-3">
        {visible.length === 0 ? <span className="truncate text-muted-foreground">{query.isPending ? "Loading usage…" : "View accounts"}</span> : visible.map(account => <span key={account.id} className="flex shrink-0 items-center gap-1.5"><AiIcon {...iconOf({ providerId: account.id }, account.id)} className="size-4" />{account.state === AccountUsageKind.Limits ? `${indicatorWindow(account)?.usedPercent ?? "—"}%` : account.state === AccountUsageKind.Balance && account.balances[0] !== undefined ? usageMoney(account.balances[0].remaining, account.balances[0].currency) : "View usage"}</span>)}
      </span>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" aria-label="Account usage" className="w-[28rem] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"><AccountUsagePanel /></PopoverContent>
  </Popover>;
}
