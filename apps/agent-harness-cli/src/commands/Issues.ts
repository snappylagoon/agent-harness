import { IssueActorKind as IssueActorKindSchema, IssueCloseReason, IssueState } from "@agent-harness/protocol";


import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";

// The issues of a project board (the app calls them tasks). The wire says `issue`; so does the CLI.

const STATES: readonly string[] = IssueState.options;
const REASONS: readonly string[] = IssueCloseReason.options;
const ACTOR_KINDS: readonly string[] = IssueActorKindSchema.options;
type IssueActorKind = (typeof IssueActorKindSchema.options)[number];
type IssueStateName = (typeof IssueState.options)[number];
type IssueCloseReasonName = (typeof IssueCloseReason.options)[number];

// The state and its close reason are one type, the rest of the row another (a row is both).
type IssueLifecycle = { state: string; closeReason: string | null };
type IssueRow = IssueLifecycle & {
  id: string;
  projectId: string;
  sessionId: string | null;
  number: number;
  title: string;
  body: string;
  assigneeKind: string | null;
  assigneeRef: string | null;
  externalRef: string | null;
  labels: readonly string[];
  links?: readonly LinkRow[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
};
type LinkRow = { role: string; sessionId: string; turnId: string; jobId: string | null; agentRef: string | null };
type EventRow = { seq: number; kind: string; actorKind: string; actorRef: string; data: Record<string, unknown> | null; createdAt: string };

const assigneeOf = (i: IssueRow): string => (i.assigneeKind === null ? "-" : `${i.assigneeKind}:${i.assigneeRef}`);
const stateOf = (i: IssueRow): string => (i.closeReason === null ? i.state : `${i.state} (${i.closeReason})`);

const issuesTable = (issues: readonly IssueRow[]): string =>
  orNone(renderTable(["id", "no", "state", "title", "assignee", "labels"], issues.map((i) => [i.id, `#${i.number}`, stateOf(i), i.title, assigneeOf(i), i.labels.join(",") || "-"])), issues.length, "issues");

/** One line per link: role, session id, turn id, job id and agent. */
const linkLine = (l: LinkRow): string => `${l.role} session=${l.sessionId} turn=${l.turnId} job=${l.jobId ?? "-"} agent=${l.agentRef ?? "-"}`;

const issuePairs = (i: IssueRow): string =>
  renderPairs([
    ["id", i.id],
    ["number", `#${i.number}`],
    ["title", i.title],
    ["state", stateOf(i)],
    ["project", i.projectId],
    ["session", i.sessionId],
    ["assignee", assigneeOf(i)],
    ["labels", i.labels.join(", ") || "-"],
    ["external", i.externalRef],
    ["created", i.createdAt],
    ["updated", i.updatedAt],
    ["closed", i.closedAt],
    ["body", i.body === "" ? "-" : i.body],
  ]) + (i.links ?? []).map((l) => `\nlink: ${linkLine(l)}`).join("");

const eventsTable = (events: readonly EventRow[]): string =>
  orNone(renderTable(["seq", "kind", "by", "data", "at"], events.map((e) => [String(e.seq), e.kind, `${e.actorKind}:${e.actorRef}`, e.data === null ? "-" : JSON.stringify(e.data), e.createdAt])), events.length, "events");

/** `person:<id>` or `agent:<name>`. */
function actorOf(text: string, name: string): { kind: IssueActorKind; ref: string } {
  const at = text.indexOf(":");
  const kind = at < 0 ? "" : text.slice(0, at);
  const ref = at < 0 ? "" : text.slice(at + 1);
  if (!ACTOR_KINDS.includes(kind) || ref === "") {
    throw new UsageError(`--${name} ${text}: ${ACTOR_KINDS.map((k) => `${k}:<ref>`).join(" or ")}`);
  }
  return { kind: kind as IssueActorKind, ref };
}

const oneOf = (value: string | undefined, allowed: readonly string[], name: string): string | undefined => {
  if (value !== undefined && !allowed.includes(value)) {
    throw new UsageError(`--${name} ${value}: one of ${allowed.join(", ")}`);
  }
  return value;
};

const issuesCreate: Command = {
  path: ["issues", "create"],
  summary: "Make an issue on a project's board; with --session it is also on that chat's board",
  usage: "<title>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("project", "string", "The project (needed unless --session is given)", { value: "<project>" }),
    flag("session", "string", "The chat whose board the issue is on", { value: "<session>" }),
    flag("body", "string", "The text of the issue", { value: "<text>" }),
    flag("parent", "string", "An issue of the same project this one is a part of", { value: "<issue>" }),
    flag("assignee", "string", `Who works on it (${ACTOR_KINDS.map((k) => `${k}:<ref>`).join(" or ")})`, { value: "<actor>" }),
    flag("label", "list", "A label (repeatable)", { value: "<label>" }),
    flag("external-ref", "string", "A reference to the same work elsewhere", { value: "<ref>" }),
  ],
  examples: ["agha issues create \"Fix the login\" --project shop --label bug"],
  async run(ctx) {
    const project = ctx.flags.string("project");
    const session = ctx.flags.string("session");
    if (project === undefined && session === undefined) {
      throw new UsageError("give --project or --session");
    }
    const body = ctx.flags.string("body");
    const parent = ctx.flags.string("parent");
    const assignee = ctx.flags.string("assignee");
    const labels = ctx.flags.list("label");
    const external = ctx.flags.string("external-ref");
    const issue = await ctx.client.issues.create({
      title: ctx.args[0]!,
      ...(project === undefined ? {} : { projectId: project }),
      ...(session === undefined ? {} : { sessionId: session }),
      ...(body === undefined ? {} : { body }),
      ...(parent === undefined ? {} : { parentId: parent }),
      ...(assignee === undefined ? {} : { assignee: actorOf(assignee, "assignee") }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(external === undefined ? {} : { externalRef: external }),
    });
    ctx.print(issue, () => issuePairs(issue));
  },
};

const issuesGet: Command = {
  path: ["issues", "get"],
  summary: "One issue with its labels and links (the turns that made, worked on and reviewed it)",
  usage: "<issue>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha issues get iss_1"],
  async run(ctx) {
    const issue = await ctx.client.issues.get({ issueId: ctx.args[0]! });
    ctx.print(issue, () => issuePairs(issue));
  },
};

const issuesList: Command = {
  path: ["issues", "list"],
  summary: "A board: the issues of a project, or only those of one chat",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("project", "string", "The project (needed unless --session is given)", { value: "<project>" }),
    flag("session", "string", "Only this chat's board", { value: "<session>" }),
    flag("state", "string", `Only this state (${STATES.join(", ")})`, { value: "<state>" }),
    flag("assignee", "string", "Only this assignee (person:<id> or agent:<name>)", { value: "<actor>" }),
    flag("label", "string", "Only issues with this label", { value: "<label>" }),
  ],
  examples: ["agha issues list --project shop --state open"],
  async run(ctx) {
    const project = ctx.flags.string("project");
    const session = ctx.flags.string("session");
    if (project === undefined && session === undefined) {
      throw new UsageError("give --project or --session");
    }
    const state = oneOf(ctx.flags.string("state"), STATES, "state");
    const assignee = ctx.flags.string("assignee");
    const label = ctx.flags.string("label");
    const page = await ctx.client.issues.list({
      ...(project === undefined ? {} : { projectId: project }),
      ...(session === undefined ? {} : { sessionId: session }),
      ...(state === undefined ? {} : { state: state as IssueStateName }),
      ...(assignee === undefined ? {} : { assignee }),
      ...(label === undefined ? {} : { label }),
    });
    ctx.print(page, () => issuesTable(page.items));
  },
};

const issuesUpdate: Command = {
  path: ["issues", "update"],
  summary: "Change an issue (reads it first unless --expected-updated-at is given, so a write over a newer copy is issue_conflict); --label sets the whole label set",
  usage: "<issue>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("state", "string", `The new state (${STATES.join(", ")})`, { value: "<state>" }),
    flag("close-reason", "string", `Why it is closed (${REASONS.join(", ")}); needed with --state ${IssueState.enum.closed}`, { value: "<reason>" }),
    flag("assignee", "string", "Who works on it (person:<id> or agent:<name>); \"none\" removes the assignee", { value: "<actor>" }),
    flag("label", "list", "A label; the labels given are the whole set after the change (repeatable)", { value: "<label>" }),
    flag("title", "string", "The new title", { value: "<title>" }),
    flag("body", "string", "The new text", { value: "<text>" }),
    flag("expected-updated-at", "string", "The updated_at you read; another write since then is issue_conflict", { value: "<time>" }),
  ],
  examples: [`agha issues update iss_1 --state ${IssueState.enum.closed} --close-reason ${IssueCloseReason.enum.completed}`, "agha issues update iss_1 --assignee agent:explorer --label bug"],
  async run(ctx) {
    const state = oneOf(ctx.flags.string("state"), STATES, "state");
    const reason = oneOf(ctx.flags.string("close-reason"), REASONS, "close-reason");
    const assignee = ctx.flags.string("assignee");
    const labels = ctx.flags.list("label");
    const title = ctx.flags.string("title");
    const body = ctx.flags.string("body");
    if ([state, reason, assignee, title, body].every((v) => v === undefined) && labels.length === 0) {
      throw new UsageError("give --state, --close-reason, --assignee, --label, --title or --body");
    }
    const who = assignee === undefined ? undefined : assignee === "none" ? null : actorOf(assignee, "assignee");
    const issueId = ctx.args[0]!;
    const expected = ctx.flags.string("expected-updated-at") ?? (await ctx.client.issues.get({ issueId })).updatedAt;
    const issue = await ctx.client.issues.update({
      issueId,
      ...(state === undefined ? {} : { state: state as IssueStateName }),
      ...(reason === undefined ? {} : { closeReason: reason as IssueCloseReasonName }),
      ...(who === undefined ? {} : { assignee: who }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(title === undefined ? {} : { title }),
      ...(body === undefined ? {} : { body }),
      expectedUpdatedAt: expected,
    });
    ctx.print(issue, () => issuePairs(issue));
  },
};

const issuesComment: Command = {
  path: ["issues", "comment"],
  summary: "Add a comment to the log of an issue",
  usage: "<issue> <text>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha issues comment iss_1 \"Reproduced on main\""],
  async run(ctx) {
    const event = await ctx.client.issues.comment({ issueId: ctx.args[0]!, text: ctx.args[1]! });
    ctx.print(event, () => eventsTable([event]));
  },
};

const issuesEvents: Command = {
  path: ["issues", "events"],
  summary: "The log of an issue (changes and comments), oldest first",
  usage: "<issue>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha issues events iss_1"],
  async run(ctx) {
    const page = await ctx.client.issues.events({ issueId: ctx.args[0]! });
    ctx.print(page, () => eventsTable(page.items));
  },
};

export const ISSUE_COMMANDS: readonly Command[] = [issuesCreate, issuesGet, issuesList, issuesUpdate, issuesComment, issuesEvents];
