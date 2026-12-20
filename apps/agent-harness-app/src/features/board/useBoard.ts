import { isAgentError } from "@agent-harness/client-sdk";
import type { MethodParams } from "@agent-harness/client-sdk";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useBoardClient } from "./BoardClient";
import { keys } from "../../client/Query";
import { useHostPublishes } from "../events/useHostPublishes";
import { notifyError, notifyInfo } from "../../lib/Toast";
import { ISSUE_ERROR, moveTarget, scopeParams } from "./Board";
import type { BoardColumn, BoardIssue, BoardScope } from "./Board";


const EventDomain = { Issue: "issue" } as const;
export const ISSUES_FALLBACK_POLL_MS = 60_000;
export const issuesPollInterval = (hostPublishesIssues: boolean): number | false => (hostPublishesIssues ? false : ISSUES_FALLBACK_POLL_MS);
const PAGE_SIZE = 200;
const MAX_PAGES = 5;
export const CONFLICT_MESSAGE = "This task changed, the board was refreshed";

export type CreateIssueInput = Pick<MethodParams<"issues.create">, "title" | "body" | "assignee" | "milestoneId">;
export type UpdateIssueInput = Omit<MethodParams<"issues.update">, "issueId" | "expectedUpdatedAt">;

export function useIssues(scope: BoardScope) {
  const client = useBoardClient();
  const params = scopeParams(scope);
  const publishes = useHostPublishes(EventDomain.Issue);
  return useQuery({
    queryKey: keys.issues.list(params),
    queryFn: async (): Promise<BoardIssue[]> => {
      const all: BoardIssue[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < MAX_PAGES; pages += 1) {
        const page = await client.issues.list({ ...params, limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) });
        all.push(...page.items);
        if (page.nextCursor === null) {
          break;
        }
        cursor = page.nextCursor;
      }
      return all;
    },
    retry: false,
    refetchInterval: issuesPollInterval(publishes),
  });
}

function useWriteFailure() {
  const queries = useQueryClient();
  return (error: unknown): void => {
    if (isAgentError(error) && error.code === ISSUE_ERROR.Conflict) {
      void queries.invalidateQueries({ queryKey: keys.issues.all });
      notifyInfo(CONFLICT_MESSAGE);
      return;
    }
    notifyError(error);
  };
}

const useRefresh = () => {
  const queries = useQueryClient();
  return () => queries.invalidateQueries({ queryKey: keys.issues.all });
};

export function useCreateIssue(scope: BoardScope) {
  const client = useBoardClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (input: CreateIssueInput) => client.issues.create({ ...input, ...scopeParams(scope) }),
    onSuccess: refresh,
    onError: notifyError,
  });
}

export type PositionShift = { issue: BoardIssue; position: number };
export type MoveInput = { issue: BoardIssue; to: BoardColumn;  position?: number; shifts?: readonly PositionShift[] };

export function useMoveIssue() {
  const client = useBoardClient();
  const refresh = useRefresh();
  const fail = useWriteFailure();
  return useMutation({
    mutationFn: async ({ issue, to, position, shifts = [] }: MoveInput) => {
      for (const shift of shifts) {
        await client.issues.update({ issueId: shift.issue.id, position: shift.position, expectedUpdatedAt: shift.issue.updatedAt });
      }
      return client.issues.update({ issueId: issue.id, ...(to === issue.state ? {} : moveTarget(to)), ...(position === undefined ? {} : { position }), expectedUpdatedAt: issue.updatedAt });
    },
    onSuccess: refresh,
    onError: fail,
  });
}

export function useUpdateIssue() {
  const client = useBoardClient();
  const refresh = useRefresh();
  const fail = useWriteFailure();
  return useMutation({
    mutationFn: ({ issue, changes }: { issue: BoardIssue; changes: UpdateIssueInput }) =>
      client.issues.update({ ...changes, issueId: issue.id, expectedUpdatedAt: issue.updatedAt }),
    onSuccess: refresh,
    onError: fail,
  });
}

export function useIssueEvents(issueId: string | null) {
  const client = useBoardClient();
  return useQuery({
    queryKey: keys.issues.events(issueId ?? ""),
    queryFn: async () => (await client.issues.events({ issueId: issueId as string })).items,
    enabled: issueId !== null,
    retry: false,
  });
}

export function useComment(issueId: string) {
  const client = useBoardClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => client.issues.comment({ issueId, text }),
    onSuccess: () => queries.invalidateQueries({ queryKey: keys.issues.events(issueId) }),
    onError: notifyError,
  });
}

export function useIssueReference(reference: { projectId: string; number: number } | null) {
  const client = useBoardClient();
  const params = reference === null ? null : { projectId: reference.projectId, number: reference.number };
  return useQuery({
    queryKey: keys.issues.list(params ?? {}),
    queryFn: async () => {
      if (params === null) return null;
      const page = await client.issues.list({ ...params, limit: 1 });
      return page.items[0] ?? null;
    },
    enabled: reference !== null,
    retry: false,
  });
}

export function useMilestones(projectId: string | null) {
  const client = useBoardClient();
  return useQuery({
    queryKey: keys.issues.milestones(projectId),
    queryFn: async () => projectId === null ? [] : (await client.milestones.list({ projectId })).items,
    enabled: projectId !== null,
    retry: false,
  });
}

export function useCreateMilestone(projectId: string) {
  const client = useBoardClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (title: string) => client.milestones.create({ projectId, title }),
    onSuccess: refresh,
    onError: notifyError,
  });
}

export function useUpdateMilestone() {
  const client = useBoardClient();
  const refresh = useRefresh();
  const fail = useWriteFailure();
  return useMutation({
    mutationFn: (input: MethodParams<"milestones.update">) => client.milestones.update(input),
    onSuccess: refresh,
    onError: fail,
  });
}
