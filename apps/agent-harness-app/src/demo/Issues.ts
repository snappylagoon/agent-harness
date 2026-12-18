import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import type { MethodResult } from "@agent-harness/client-sdk";

import type { DemoContext } from "./Context";
import type { DemoProjects } from "./Projects";

// The issues (the app's tasks) of the demo world: in memory, with the host's rules (the transition table, `closed` with a reason, a stale write is a
// conflict, a number per project, the log appended). The project of an issue given a session is the session's project.

type Issue = MethodResult<"issues.get">;
type Event = MethodResult<"issues.comment">;
type State = Issue["state"];

/**
 * The transition table of `ISSUE_TRANSITIONS` (`@agent-harness/core`), spelled here because the core barrel pulls Node's crypto into the browser
 * build; tests/app/DemoIssues.test.ts holds the two equal.
 */
export const DEMO_ISSUE_TRANSITIONS: Readonly<Record<State, readonly State[]>> = {
  open: ["in_progress", "in_review", "closed"],
  in_progress: ["open", "in_review", "closed"],
  in_review: ["open", "in_progress", "closed"],
  closed: ["open", "in_progress"],
};

const ACTOR = { kind: "person", ref: "demo-user" } as const;
type Actor = { kind: Issue["createdByKind"]; ref: string };

/** An issue link as the wire view has it. */
export type DemoIssueLink = Issue["links"][number];

/** The scripted methods and `link`: a hook for tests to record a link, as the host does when a turn creates or delegates an issue (the wire has no write for it). */
export type DemoIssues = { readonly script: Script; readonly link: (issueId: string, link: Omit<DemoIssueLink, "createdAt">) => void };

export function createIssues(context: DemoContext, projects: DemoProjects): DemoIssues {
  const issues: Issue[] = [];
  const events = new Map<string, Event[]>();
  const sessionProject = (sessionId: string): string | undefined => {
    const bound = (projects.script["sessions.project.get"] as (params: unknown) => { project: { id: string } | null })({ sessionId });
    return bound.project?.id;
  };
  const projectIdOf = (projectId: string | undefined, sessionId: string | undefined): string => {
    const bound = sessionId === undefined ? undefined : sessionProject(sessionId);
    if (sessionId !== undefined && bound === undefined) {
      throw fail("issue_invalid", `The chat ${sessionId} is not in a project`);
    }
    if (bound === undefined && projectId === undefined) {
      throw fail("issue_invalid", "Give a project or a chat");
    }
    // resolves an id or a slug, and refuses an unknown project
    const found = (projects.script["projects.get"] as (params: unknown) => { id: string })({ projectId: bound ?? projectId });
    if (bound !== undefined && projectId !== undefined && projectId !== bound && projectId !== found.id) {
      throw fail("issue_invalid", "The project is not the chat's project");
    }
    return found.id;
  };
  const find = (issueId: string): Issue => {
    const found = issues.find((issue) => issue.id === issueId);
    if (found === undefined) {
      throw fail("issue_not_found", `No issue ${issueId}`);
    }
    return found;
  };
  const log = (issue: Issue, kind: Event["kind"], data: Event["data"], actor: Actor = ACTOR): Event => {
    const list = events.get(issue.id) ?? [];
    const event: Event = { id: context.nextId("issue_event"), issueId: issue.id, seq: list.length + 1, kind, actorKind: actor.kind, actorRef: actor.ref, data, createdAt: context.now() };
    events.set(issue.id, [...list, event]);
    return event;
  };
  const view = (issue: Issue): Issue => ({ ...issue, labels: [...issue.labels], links: [...issue.links] });
  const clean = (labels: readonly string[]): string[] => [...new Set(labels.map((label) => label.trim().toLowerCase()).filter((label) => label !== ""))].sort();
  const checkLabels = (labels: string[]): string[] => {
    if (labels.length > 20 || labels.some((label) => label.length > 50)) {
      throw fail("issue_invalid", "At most 20 labels of at most 50 characters");
    }
    return labels;
  };

  const script: Script = {
    "issues.create": (params) => {
      const p = params as { title: string; body?: string; projectId?: string; sessionId?: string; parentId?: string; assignee?: Actor; labels?: string[]; position?: number; externalRef?: string };
      const projectId = projectIdOf(p.projectId, p.sessionId);
      if (p.title.length > 200 || (p.body ?? "").length > 20_000) {
        throw fail("issue_invalid", "The title is at most 200 characters, the body at most 20000");
      }
      if (p.parentId !== undefined && find(p.parentId).projectId !== projectId) {
        throw fail("issue_invalid", "The parent is an issue of another project");
      }
      const at = context.now();
      const issue: Issue = {
        id: context.nextId("issue"),
        tenant: "demo",
        projectId,
        sessionId: p.sessionId ?? null,
        parentId: p.parentId ?? null,
        number: issues.filter((one) => one.projectId === projectId).length + 1,
        title: p.title,
        body: p.body ?? "",
        state: "open",
        closeReason: null,
        assigneeKind: p.assignee?.kind ?? null,
        assigneeRef: p.assignee?.ref ?? null,
        createdByKind: ACTOR.kind,
        createdByRef: ACTOR.ref,
        externalRef: p.externalRef ?? null,
        position: p.position ?? 0,
        labels: checkLabels(clean(p.labels ?? [])),
        links: [],
        createdAt: at,
        updatedAt: at,
        closedAt: null,
      };
      issues.push(issue);
      log(issue, "created", { title: issue.title });
      return view(issue);
    },
    "issues.get": (params) => view(find((params as { issueId: string }).issueId)),
    "issues.list": (params) => {
      const p = params as { projectId?: string; sessionId?: string; state?: State; assignee?: string; label?: string };
      const projectId = projectIdOf(p.projectId, p.sessionId);
      const items = issues
        .filter((issue) => issue.projectId === projectId)
        .filter((issue) => p.sessionId === undefined || issue.sessionId === p.sessionId)
        .filter((issue) => p.state === undefined || issue.state === p.state)
        .filter((issue) => p.assignee === undefined || `${issue.assigneeKind}:${issue.assigneeRef}` === p.assignee)
        .filter((issue) => p.label === undefined || issue.labels.includes(p.label.toLowerCase()))
        .sort((a, b) => a.position - b.position || a.number - b.number);
      return { items: items.map(view), nextCursor: null };
    },
    "issues.update": (params) => {
      const p = params as { issueId: string; state?: State; closeReason?: Issue["closeReason"]; assignee?: Actor | null; labels?: string[]; title?: string; body?: string; position?: number; expectedUpdatedAt?: string };
      const issue = find(p.issueId);
      if (p.expectedUpdatedAt !== undefined && p.expectedUpdatedAt !== issue.updatedAt) {
        throw fail("issue_conflict", `The issue changed since ${p.expectedUpdatedAt}: read it again`);
      }
      const next = p.state ?? issue.state;
      if (p.state !== undefined && p.state !== issue.state && !DEMO_ISSUE_TRANSITIONS[issue.state].includes(p.state)) {
        throw fail("issue_transition_invalid", `An issue cannot go from ${issue.state} to ${p.state}`);
      }
      if (next === "closed" && issue.state !== "closed" && p.closeReason === undefined) {
        throw fail("issue_invalid", "Closing an issue needs a close reason");
      }
      if (next !== "closed" && p.closeReason !== undefined) {
        throw fail("issue_invalid", "A close reason is for a closed issue");
      }
      const labels = p.labels === undefined ? undefined : checkLabels(clean(p.labels));
      if (p.state !== undefined && p.state !== issue.state) {
        const reopened = issue.state === "closed";
        log(issue, reopened ? "reopened" : "state_changed", { from: issue.state, to: p.state, ...(p.closeReason === undefined ? {} : { closeReason: p.closeReason }) });
        issue.state = p.state;
        issue.closeReason = p.state === "closed" ? (p.closeReason ?? null) : null;
        issue.closedAt = p.state === "closed" ? context.now() : null;
      }
      if (p.assignee !== undefined) {
        log(issue, "assigned", { assignee: p.assignee === null ? null : `${p.assignee.kind}:${p.assignee.ref}` });
        issue.assigneeKind = p.assignee?.kind ?? null;
        issue.assigneeRef = p.assignee?.ref ?? null;
      }
      if (labels !== undefined) {
        for (const added of labels.filter((label) => !issue.labels.includes(label))) {
          log(issue, "labeled", { label: added });
        }
        for (const removed of issue.labels.filter((label) => !labels.includes(label))) {
          log(issue, "unlabeled", { label: removed });
        }
        issue.labels = labels;
      }
      const changed = ["title", "body", "position"].filter((field) => p[field as "title" | "body" | "position"] !== undefined);
      if (changed.length > 0) {
        log(issue, "updated", { fields: changed });
        issue.title = p.title ?? issue.title;
        issue.body = p.body ?? issue.body;
        issue.position = p.position ?? issue.position;
      }
      issue.updatedAt = context.now();
      return view(issue);
    },
    "issues.comment": (params) => {
      const { issueId, text } = params as { issueId: string; text: string };
      if (text.length > 10_000) {
        throw fail("issue_invalid", "A comment is at most 10000 characters");
      }
      const issue = find(issueId);
      const event = log(issue, "commented", { text });
      issue.updatedAt = context.now();
      return event;
    },
    "issues.events": (params) => ({ items: [...(events.get(find((params as { issueId: string }).issueId).id) ?? [])], nextCursor: null }),
  };
  const link = (issueId: string, one: Omit<DemoIssueLink, "createdAt">): void => {
    const issue = find(issueId);
    issue.links = [...issue.links, { ...one, createdAt: context.now() }];
  };
  return { script, link };
}
