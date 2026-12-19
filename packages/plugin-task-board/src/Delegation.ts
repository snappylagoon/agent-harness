import { IssueLinkRole } from "@agent-harness/core";
import type { Issue, IssueLink } from "@agent-harness/sessions";
import { IssueService } from "@agent-harness/sessions/services/Issues";
import {
  childLabels,
  delegateBrief,
  delegateResultNotes,
  linkedTurnOf,
  reviewBrief,
  settleIssueFor,
  settleOf,
  startIssueFor,
  startReviewFor,
} from "@agent-harness/sessions/services/DelegateIssues";
import { RunKind, runKindOf } from "@agent-harness/sessions/services/ReviewRun";
import type { DelegatePrepareInput, DelegatePreparedRun, IDelegateLifecycle } from "@agent-harness/sessions/services";

export interface ITaskBoardDelegationTracker {
  /** Acquire a lease for an active task-attached delegation run; returns a release callback. */
  acquireRun?(): () => void;
}

/**
 * Task Board's implementation of `IDelegateLifecycle`.
 * Owns issue resolution, review run detection, brief generation, start/settle transitions (within the
 * caller's transaction), and job result notes.
 */
export function createTaskBoardDelegation(tracker: ITaskBoardDelegationTracker = {}): IDelegateLifecycle {
  return {
    async prepare(input: DelegatePrepareInput): Promise<DelegatePreparedRun | null> {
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
        console.warn(`issue #${input.issueNumber} could not be read for ${input.delegate}: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (scoped && (issue === null || issue.id !== input.scopedIssueId)) {
        throw new Error("Scoped child requires its job-owned issue");
      }

      if (issue === null || issues === null) {
        return null;
      }

      const resolvedIssue = issue;
      const resolvedIssues = issues;
      const review = runKindOf(resolvedIssue.state, scoped, input.delegate) === RunKind.Review;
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
          : delegateBrief(resolvedIssue, input.task, input.scrub),
        async onStart(start) {
          try {
            const unitIssues = new IssueService({ uow: start.unit, access: input.access, tenant: input.parentTenant, clock: input.clock });
            const startInput = {
              issue: resolvedIssue,
              delegate: input.delegate,
              childSessionId: start.childSessionId,
              childTurnId: start.childTurnId,
              jobId: start.jobId,
              agentRef: start.agentRef,
            };
            await (review ? startReviewFor(unitIssues, input.caller, startInput) : startIssueFor(unitIssues, input.caller, startInput));
          } catch (error) {
            console.warn(`issue #${resolvedIssue.number} could not be started for ${input.delegate}: ${error instanceof Error ? error.message : String(error)}`);
          }
        },
        async onSettle(settle) {
          try {
            const unitIssues = settle.unit === input.uow
              ? resolvedIssues
              : new IssueService({ uow: settle.unit, access: input.access, tenant: input.parentTenant, clock: input.clock });
            await settleIssueFor(unitIssues, input.caller, resolvedIssue.id, input.delegate, settleOf(input.delegate, settle.status, settle.said, input.scrub, review));
            await settle.unit.commit();
          } catch (error) {
            console.warn(`issue #${resolvedIssue.number} could not be settled for ${input.delegate}: ${error instanceof Error ? error.message : String(error)}`);
          }
        },
        onRelease: releaseOnce,
      };
    },

    async resultNotes(uow, job) {
      return await delegateResultNotes(uow, job);
    },
  };
}
