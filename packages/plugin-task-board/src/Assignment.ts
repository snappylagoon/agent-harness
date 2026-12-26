import { IssueLinkRole } from "@agent-harness/core";
import type { Issue, IssueLink } from "@agent-harness/sessions";
import {
  IssueService,
  RunKind,
  childLabels,
  delegateBrief as assignmentBrief,
  delegateResultNotes as assignmentResultNotes,
  linkedTurnOf,
  reviewBrief,
  runKindOf,
  settleIssueFor,
  settleOf,
  startIssueFor,
  startReviewFor,
} from "@agent-harness/sessions/services";
import type { DelegatePrepareInput as AssignmentPrepareInput, DelegatePreparedRun as AssignmentPreparedRun, IDelegateLifecycle as AssignmentLifecycle } from "@agent-harness/sessions/services";

export interface ITaskBoardAssignmentTracker {
  acquireRun?(): () => void;
}

export function createTaskBoardAssignment(tracker: ITaskBoardAssignmentTracker = {}): AssignmentLifecycle {
  return {
    async prepare(input: AssignmentPrepareInput): Promise<AssignmentPreparedRun | null> {
      const subagent = input.delegate;
      const scoped = input.scopedIssueId !== undefined;
      if (input.issueNumber === undefined) {
        if (scoped) {
          throw new Error("Scoped child requires its job-owned issue");
        }
        return null;
      }

      let issues: IssueService | null = null;
      let issue: Issue | null = null;
      let links: readonly IssueLink[] = [];

      try {
        const bound = await input.uow.sessionProjects.get(input.parentSessionId);
        if (bound !== null) {
          issues = new IssueService({ uow: input.uow, access: input.access, tenant: input.parentTenant, clock: input.clock });
          const view = await issues.getByNumber(input.caller, bound.projectId, input.issueNumber);
          issue = view.issue;
          links = view.links;
        }
      } catch (error) {
        if (scoped) {
          throw new Error("Scoped child issue could not be resolved");
        }
        console.warn(`issue #${input.issueNumber} could not be read for ${subagent}: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (scoped && (issue === null || issue.id !== input.scopedIssueId)) {
        throw new Error("Scoped child requires its job-owned issue");
      }

      if (issue === null || issues === null) {
        return null;
      }

      const resolvedIssue = issue;
      const resolvedIssues = issues;
      const review = runKindOf(resolvedIssue.state, scoped, subagent) === RunKind.Review;
      const releaseRun = tracker.acquireRun?.();
      let released = false;
      const releaseOnce = (): void => {
        if (!released) {
          released = true;
          releaseRun?.();
        }
      };

      return {
        labels: childLabels(input.parentLabels, resolvedIssue.number),
        message: review
          ? reviewBrief(resolvedIssue, linkedTurnOf(links, IssueLinkRole.Origin), linkedTurnOf(links, IssueLinkRole.Worker, true), input.task, input.scrub)
          : assignmentBrief(resolvedIssue, input.task, input.scrub),
        async onStart(start) {
          try {
            const unitIssues = new IssueService({ uow: start.unit, access: input.access, tenant: input.parentTenant, clock: input.clock });
            const startInput = {
              issue: resolvedIssue,
              delegate: subagent,
              childSessionId: start.childSessionId,
              childTurnId: start.childTurnId,
              jobId: start.jobId,
              agentRef: start.agentRef,
            };
            await (review ? startReviewFor(unitIssues, input.caller, startInput) : startIssueFor(unitIssues, input.caller, startInput));
          } catch (error) {
            console.warn(`issue #${resolvedIssue.number} could not be started for ${subagent}: ${error instanceof Error ? error.message : String(error)}`);
          }
        },
        async onSettle(settle) {
          try {
            const unitIssues = settle.unit === input.uow
              ? resolvedIssues
              : new IssueService({ uow: settle.unit, access: input.access, tenant: input.parentTenant, clock: input.clock });
            await settleIssueFor(unitIssues, input.caller, resolvedIssue.id, subagent, settleOf(subagent, settle.status, settle.said, input.scrub, review));
            await settle.unit.commit();
          } catch (error) {
            console.warn(`issue #${resolvedIssue.number} could not be settled for ${subagent}: ${error instanceof Error ? error.message : String(error)}`);
          }
        },
        onRelease: releaseOnce,
      };
    },

    async resultNotes(uow, job) {
      return await assignmentResultNotes(uow, job);
    },
  };
}

export const createTaskBoardDelegation = createTaskBoardAssignment;
export type ITaskBoardDelegationTracker = ITaskBoardAssignmentTracker;
