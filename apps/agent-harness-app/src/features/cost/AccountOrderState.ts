import { useCallback, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keys } from "../../client/Query";
import { readPluginState, writePluginState } from "../../lib/PluginState";
import { ACCOUNT_ORDER_KEY, OrderEvent, OrderPhase, accountOrder } from "./AccountOrder";
import type { AccountOrder, AccountOrderEvent } from "./AccountOrder";

function savedOrder(): AccountOrder {
  const saved = readPluginState<unknown>("app", ACCOUNT_ORDER_KEY);
  return { kind: OrderPhase.Idle, order: Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === "string"))] : [] };
}

/** One feature-owned reducer shared through the existing query cache. Only settled orders reach storage. */
export function useAccountOrder(accounts: readonly { id: string }[] | undefined) {
  const queries = useQueryClient();
  const { data: state } = useQuery({ queryKey: keys.usage.accountOrder, queryFn: savedOrder, initialData: savedOrder, enabled: false, staleTime: Infinity, gcTime: Infinity });
  const dispatch = useCallback((event: AccountOrderEvent) => {
    const current = queries.getQueryData<AccountOrder>(keys.usage.accountOrder) ?? savedOrder();
    const next = accountOrder(current, event);
    if (next === current) return;
    queries.setQueryData(keys.usage.accountOrder, next);
    if (next.kind === OrderPhase.Idle) writePluginState("app", ACCOUNT_ORDER_KEY, next.order);
  }, [queries]);
  const ids = useMemo(() => accounts?.map(account => account.id), [accounts]);
  useEffect(() => { if (ids !== undefined) dispatch({ kind: OrderEvent.Reconcile, ids }); }, [ids, dispatch]);
  return { state, dispatch };
}
