import { useEffect, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { useClient } from "../../client/ClientProvider";
import { eventHubOf } from "../events/EventHub";
import { SELF_EDIT_EVENTS } from "./Notifications";
import { formatUsd } from "../../lib/Format";


export type PendingApproval = {
  readonly approvalId: string;
  readonly sha: string;
  readonly gates: readonly { readonly id: string; readonly status: string }[];
  readonly costUsd: number | string;
  readonly costIsSnapshot?: boolean;
  readonly protectedTouched: readonly string[];
  readonly diffStat: { readonly files: number; readonly insertions: number; readonly deletions: number };
  readonly reasons: readonly string[];
};

const DECISION = { Approve: "approve", Reject: "reject" } as const;

let pending: readonly PendingApproval[] = [];
const listeners = new Set<() => void>();
const publish = (next: readonly PendingApproval[]): void => {
  pending = next;
  for (const listener of listeners) listener();
};

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown): string[] => list(value).filter((one): one is string => typeof one === "string");

export function requestOf(data: Record<string, unknown>): PendingApproval | null {
  const stat = (data["diff_stat"] ?? {}) as Record<string, unknown>;
  if (typeof data["approval_id"] !== "string" || typeof data["sha"] !== "string") return null;
  const cost = data["cost_usd"];
  if ((typeof cost !== "string" && typeof cost !== "number") || (typeof cost === "number" && (!Number.isFinite(cost) || cost < 0))) return null;
  return {
    approvalId: data["approval_id"],
    sha: data["sha"],
    gates: list(data["gates"]).map((one) => ({ id: String((one as Record<string, unknown>)["id"]), status: String((one as Record<string, unknown>)["status"]) })),
    costUsd: cost,
    ...(data["cost_as_of"] ? { costIsSnapshot: true } : {}),
    protectedTouched: strings(data["protected_touched"]),
    diffStat: { files: Number(stat["files"] ?? 0), insertions: Number(stat["insertions"] ?? 0), deletions: Number(stat["deletions"] ?? 0) },
    reasons: strings(data["reasons"]),
  };
}

export function applyEvent(current: readonly PendingApproval[], event: { readonly type?: unknown; readonly data?: Record<string, unknown> }): readonly PendingApproval[] {
  if (event.data === undefined) return current;
  if (event.type === SELF_EDIT_EVENTS.requested) {
    const request = requestOf(event.data);
    return request === null ? current : [...current.filter((one) => one.approvalId !== request.approvalId), request];
  }
  return event.type === SELF_EDIT_EVENTS.answered ? current.filter((one) => one.approvalId !== event.data!["approval_id"]) : current;
}

export function resetSelfEditApprovals(): void {
  publish([]);
}

const REPLAY_PAGE = 500;

export function useSelfEditApprovalEvents(): void {
  const client = useClient();
  useEffect(() => {
    let stopped = false;
    let generation = 0;
    const replay = async (): Promise<void> => {
      const mine = ++generation;
      try {
        let after = 0;
        let next: readonly PendingApproval[] = [];
        for (;;) {
          const page = await client.events.read({ types: [SELF_EDIT_EVENTS.pattern], after, limit: REPLAY_PAGE });
          if (stopped || mine !== generation) return;
          for (const item of page.events) next = applyEvent(next, item as { type?: unknown; data?: Record<string, unknown> });
          after = page.events.at(-1)?.seq ?? after;
          if (page.events.length < REPLAY_PAGE) break;
        }
        publish(next);
      } catch {
      }
    };
    const stop = eventHubOf(client).on("self_edit.", {
      onReset: () => void replay(),
      onEvent: (event) => publish(applyEvent(pending, event as { type?: unknown; data?: Record<string, unknown> })),
    });
    return () => { stopped = true; stop(); };
  }, [client]);
}

const usePending = (): readonly PendingApproval[] =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => pending,
  );

export function ApprovalCard({ request, onAnswer }: { request: PendingApproval; onAnswer: (decision: "approve" | "reject") => void }) {
  const failed = request.gates.filter((gate) => gate.status !== "PASS").length;
  return (
    <Card size="sm" data-testid="self-edit-approval" data-approval={request.approvalId}>
      <CardHeader>
        <CardTitle>Self-edit approval</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-xs">
        <span>Candidate {request.sha.slice(0, 10)}</span>
        <span>
          Gates: {request.gates.length - failed} pass, {failed} not passing
        </span>
        <span>
          Diff: {request.diffStat.files} file(s), +{request.diffStat.insertions} -{request.diffStat.deletions}
        </span>
        <span>{request.costIsSnapshot ? "Recorded cost so far" : "Cost"}: {formatUsd(request.costUsd)}</span>
        {request.protectedTouched.length === 0 ? null : <span>Protected files: {request.protectedTouched.join(", ")}</span>}
        <ul className="list-disc pl-4 text-muted-foreground">
          {request.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="gap-2">
        <Button size="xs" onClick={() => onAnswer(DECISION.Approve)}>
          Approve
        </Button>
        <Button size="xs" variant="outline" onClick={() => onAnswer(DECISION.Reject)}>
          Reject
        </Button>
      </CardFooter>
    </Card>
  );
}

export function SelfEditApprovalCards() {
  const client = useClient();
  const open = usePending();
  if (open.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="self-edit-approvals">
      {open.map((request) => (
        <ApprovalCard key={request.approvalId} request={request} onAnswer={(decision) => void client.notifications.answerSelfEdit({ approvalId: request.approvalId, decision }).catch(() => undefined)} />
      ))}
    </div>
  );
}
