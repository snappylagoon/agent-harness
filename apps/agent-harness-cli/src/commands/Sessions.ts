import type { AgentClient } from "@agent-harness/client-sdk";
import { SessionState } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { orNone, renderPairs, renderTable, shorten } from "../Format";
import { IN_FLAG, readInput, readJsonInput } from "../Input";
import { paged, PAGE_FLAGS } from "../Page";
import { approvalPolicy, followTurn, parsePairs, settingsOf, turnSucceeded } from "../Turn";
import type { TurnResult } from "../Turn";
import { confirm } from "./Mcp";
import { renderDiff, versionArgs } from "./Types";

const STATES: readonly string[] = SessionState.options;

type TranscriptItems = readonly Awaited<ReturnType<AgentClient["sessions"]["transcript"]>>["items"][number][];

/** The `--label k=v` items as a map; undefined when none is given. */
function labelsOf(ctx: Context): Record<string, string> | undefined {
  const labels = parsePairs(ctx.flags.list("label"), "label");
  return Object.keys(labels).length === 0 ? undefined : labels;
}

/** The `sessions.create` input of the flags `run`, `chat`, `attach` and `sessions new` share. */
function createInput(ctx: Context, defaults: { readonly title?: string; readonly idempotencyKey?: string }): Parameters<AgentClient["sessions"]["create"]>[0] {
  const agent = ctx.flags.string("agent");
  const agentRef = ctx.flags.string("agent-ref");
  const title = ctx.flags.string("title") ?? defaults.title;
  const labels = labelsOf(ctx);
  const project = ctx.flags.string("project");
  const workspace = ctx.flags.string("workspace");
  if (workspace !== undefined && project === undefined) {
    throw new UsageError("--workspace needs --project");
  }
  return {
    sessionType: ctx.flags.string("type") ?? "chat",
    ...(agent === undefined ? {} : { agent }),
    ...(agentRef === undefined ? {} : { agentRef }),
    ...(title === undefined ? {} : { title }),
    ...(project === undefined ? {} : { project }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(labels === undefined ? {} : { labels }),
    ...(defaults.idempotencyKey === undefined ? {} : { idempotencyKey: defaults.idempotencyKey }),
  };
}

/** A new session from the flags `run`, `chat` and `attach` share; returns its id. */
export async function newSession(ctx: Context, defaults: { readonly title?: string } = {}): Promise<string> {
  const created = await ctx.client.sessions.create(createInput(ctx, defaults));
  ctx.note(`new session ${created.session.id}`);
  return created.session.id;
}

/** A date or an instant as the ISO instant the server filters on. */
function instantOf(value: string, flagName: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) {
    throw new UsageError(`--${flagName} needs a date or an ISO time, got "${value}"`);
  }
  return time.toISOString();
}

const textOf = (parts: readonly { readonly kind: string }[]): string => parts.map((part) => ("text" in part && typeof part.text === "string" ? part.text : `<${part.kind}>`)).join(" ");

/** The turns of a transcript: each with its messages (their ids are what `branch` takes), and with `tools` its tool calls. */
function renderTranscript(items: TranscriptItems, options: { readonly full: boolean; readonly tools: boolean }): string[] {
  const cut = (text: string): string => (options.full ? text : shorten(text, 160));
  return items.flatMap((item) => [
    `-- turn ${item.turn.depth} ${item.turn.id} (${item.turn.state})`,
    ...item.messages.map((m) => `  [${m.id}] ${m.message.role}: ${cut(textOf(m.message.content))}`),
    ...(options.tools ? item.toolCalls.map((t) => `  tool ${t.call.name} ${t.state} ${shorten(JSON.stringify(t.call.input), 80)}`) : []),
  ]);
}

const ls: Command = {
  path: ["sessions", "ls"],
  summary: "List your sessions, newest activity first",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("state", "string", `Only sessions in this state (${STATES.join(", ")})`, { value: "<state>" }),
    flag("type", "string", "Only this session type", { value: "<type>" }),
    flag("agent", "string", "Only sessions of this agent reference", { value: "<ref>" }),
    flag("trigger", "string", "Only sessions started by this trigger (manual, ...)", { value: "<trigger>" }),
    flag("source", "string", "Only sessions from this source", { value: "<source>" }),
    flag("parent", "string", "Only the sub-agent sessions of this session", { value: "<session-id>" }),
    flag("top-level", "boolean", "Only the sessions with no parent (no sub-agent sessions)"),
    flag("owner", "string", "Only sessions of this owner", { value: "<owner-id>" }),
    flag("since", "string", "Created on or after this date or time", { value: "<date>" }),
    flag("until", "string", "Created before this date or time", { value: "<date>" }),
    flag("label", "list", "Only sessions with this label (repeatable: every one must match)", { value: "<k=v>" }),
    ...PAGE_FLAGS,
  ],
  examples: ["agha sessions ls --state active --limit 20", "agha sessions ls --label team=docs --since 2026-12-01 --all --json"],
  async run(ctx) {
    const state = ctx.flags.string("state");
    if (state !== undefined && !STATES.includes(state)) {
      throw new UsageError(`--state is one of ${STATES.join(", ")}`);
    }
    const type = ctx.flags.string("type");
    const agent = ctx.flags.string("agent");
    const trigger = ctx.flags.string("trigger");
    const source = ctx.flags.string("source");
    const parent = ctx.flags.string("parent");
    const owner = ctx.flags.string("owner");
    const topLevel = ctx.flags.bool("top-level");
    const since = ctx.flags.string("since");
    const until = ctx.flags.string("until");
    const labels = labelsOf(ctx);
    const page = await paged(ctx, (extra) =>
      ctx.client.sessions.list({
        ...(state === undefined ? {} : { state: state as "active" }),
        ...(type === undefined ? {} : { sessionType: type }),
        ...(agent === undefined ? {} : { agentRef: agent }),
        ...(trigger === undefined ? {} : { trigger }),
        ...(source === undefined ? {} : { source }),
        ...(parent === undefined ? {} : { parentSessionId: parent }),
        ...(topLevel ? { topLevel: true } : {}),
        ...(owner === undefined ? {} : { ownerId: owner }),
        ...(since === undefined ? {} : { createdFrom: instantOf(since, "since") }),
        ...(until === undefined ? {} : { createdTo: instantOf(until, "until") }),
        ...(labels === undefined ? {} : { labels }),
        ...extra,
      }),
    );
    ctx.print(page, () => orNone(renderTable(["id", "state", "type", "updated", "title"], page.items.map((s) => [s.id, s.state, s.sessionType, s.updatedAt, shorten(s.title, 50)])), page.items.length, "sessions"));
  },
};

const newCommand: Command = {
  path: ["sessions", "new"],
  summary: "Create a session and print its id",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("title", "string", "Title of the session", { value: "<title>" }),
    flag("type", "string", "Session type (chat by default)", { value: "<type>" }),
    flag("agent", "string", "Bind the session to this catalogue agent (its slug)", { value: "<slug>" }),
    flag("agent-ref", "string", "Legacy agent reference", { value: "<ref>" }),
    flag("project", "string", "Project (id or slug) the session works in", { value: "<project>" }),
    flag("workspace", "string", "Task folder inside the project (needs --project)", { value: "<folder>" }),
    flag("label", "list", "A label on the session (repeatable)", { value: "<k=v>" }),
    flag("idempotency-key", "string", "Create the session once, however often the command is retried", { value: "<key>" }),
  ],
  examples: ["agha sessions new --title Plan --agent reviewer --label team=docs", "agha sessions new --idempotency-key nightly-1 --json"],
  async run(ctx) {
    const key = ctx.flags.string("idempotency-key");
    const created = await ctx.client.sessions.create(createInput(ctx, key === undefined ? {} : { idempotencyKey: key }));
    ctx.print(created, () => created.session.id);
  },
};

const show: Command = {
  path: ["sessions", "show"],
  summary: "One session: its state, labels, owner, turn count, last turn and (with --transcript) the conversation",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("transcript", "boolean", "Also print the turns with their message ids")],
  examples: ["agha sessions show ses_1 --transcript"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const got = await ctx.client.sessions.get({ sessionId });
    const transcript = ctx.flags.bool("transcript") ? await ctx.client.sessions.transcript({ sessionId }) : null;
    ctx.print(transcript === null ? got : { ...got, transcript }, () => {
      const s = got.session;
      const labels = Object.entries(s.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(" ");
      const head = renderPairs([
        ["id", s.id],
        ["title", s.title],
        ["state", s.state],
        ["type", s.sessionType],
        ["agent", s.agentRef],
        ["owner", s.ownerId],
        ["trigger", s.trigger],
        ["source", s.source],
        ["labels", labels === "" ? null : labels],
        ["timeline", s.activeTimelineId],
        ["turns", got.turnCount],
        ["last turn", got.head === null ? null : `${got.head.id} (${got.head.state})`],
        ["created", s.createdAt],
        ["updated", s.updatedAt],
      ]);
      return transcript === null ? head : [head, "", ...renderTranscript(transcript.items, { full: false, tools: false })].join("\n");
    });
  },
};

const transcriptCommand: Command = {
  path: ["sessions", "transcript"],
  summary: "The turns of a timeline with their messages, paged by whole turns",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("timeline", "string", "Read this timeline (the active one by default)", { value: "<id>" }),
    flag("full", "boolean", "Do not cut long messages at 160 characters"),
    flag("tools", "boolean", "List the tool calls under each turn"),
    ...PAGE_FLAGS,
  ],
  examples: ["agha sessions transcript ses_1 --full --tools", "agha sessions transcript ses_1 --all --json"],
  async run(ctx) {
    const timeline = ctx.flags.string("timeline");
    let head: Awaited<ReturnType<AgentClient["sessions"]["transcript"]>>["timeline"] | undefined;
    const page = await paged(ctx, async (extra) => {
      const got = await ctx.client.sessions.transcript({ sessionId: ctx.args[0]!, ...(timeline === undefined ? {} : { timelineId: timeline }), ...extra });
      head ??= got.timeline;
      return got;
    });
    ctx.print({ timeline: head, ...page }, () => orNone(renderTranscript(page.items, { full: ctx.flags.bool("full"), tools: ctx.flags.bool("tools") }).join("\n"), page.items.length, "turns"));
  },
};

/** What `sessions update` and its shorthands send; `labels` replaces, so the caller passes the whole map. */
type Change = { readonly title?: string | null; readonly state?: "active" | "closed"; readonly activeTimelineId?: string; readonly labels?: Record<string, string> };

async function update(ctx: Context, sessionId: string, change: Change, verb: string): Promise<void> {
  const result = await ctx.client.sessions.update({ sessionId, ...change });
  ctx.print(result, () => `${verb} ${result.session.id}${result.session.title === null ? "" : ` (${result.session.title})`}`);
}

const updateCommand: Command = {
  path: ["sessions", "update"],
  summary: "Change a session: its title, active timeline or labels",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("title", "string", "The new title (an empty one clears it)", { value: "<title>" }),
    flag("no-title", "boolean", "Clear the title"),
    flag("timeline", "string", "Make this timeline the active one", { value: "<id>" }),
    flag("label", "list", "Set a label (repeatable)", { value: "<k=v>" }),
    flag("unset-label", "list", "Remove a label (repeatable)", { value: "<key>" }),
  ],
  examples: ["agha sessions update ses_1 --title Plan --label team=docs", "agha sessions update ses_1 --unset-label team --timeline tl_2"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const title = ctx.flags.string("title");
    const noTitle = ctx.flags.bool("no-title");
    const timeline = ctx.flags.string("timeline");
    const set = labelsOf(ctx);
    const unset = ctx.flags.list("unset-label");
    if (title !== undefined && noTitle) {
      throw new UsageError("--title and --no-title conflict: use one");
    }
    if (title === undefined && !noTitle && timeline === undefined && set === undefined && unset.length === 0) {
      throw new UsageError("nothing to change: pass --title, --no-title, --timeline, --label or --unset-label");
    }
    // labels are replaced as a whole on the server: merge into what the session has
    let labels: Record<string, string> | undefined;
    if (set !== undefined || unset.length > 0) {
      const current = (await ctx.client.sessions.get({ sessionId })).session.labels ?? {};
      labels = { ...current, ...set };
      for (const key of unset) {
        delete labels[key];
      }
    }
    await update(
      ctx,
      sessionId,
      {
        ...(noTitle ? { title: null } : title === undefined ? {} : { title: title === "" ? null : title }),
        ...(timeline === undefined ? {} : { activeTimelineId: timeline }),
        ...(labels === undefined ? {} : { labels }),
      },
      "updated",
    );
  },
};

const rename: Command = {
  path: ["sessions", "rename"],
  summary: "Set the title of a session (an empty title clears it)",
  usage: "<session-id> <title>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ['agha sessions rename ses_1 "Release plan"'],
  async run(ctx) {
    await update(ctx, ctx.args[0]!, { title: ctx.args[1]! === "" ? null : ctx.args[1]! }, "renamed");
  },
};

const close: Command = {
  path: ["sessions", "close"],
  summary: "Close a session: it takes no new turns until it is reopened",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions close ses_1"],
  async run(ctx) {
    await update(ctx, ctx.args[0]!, { state: "closed" }, "closed");
  },
};

const reopen: Command = {
  path: ["sessions", "reopen"],
  summary: "Make a closed session active again",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions reopen ses_1"],
  async run(ctx) {
    await update(ctx, ctx.args[0]!, { state: "active" }, "reopened");
  },
};

const useTimeline: Command = {
  path: ["sessions", "use-timeline"],
  summary: "Make a timeline the active one (see `sessions timelines`)",
  usage: "<session-id> <timeline-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha sessions use-timeline ses_1 tl_2"],
  async run(ctx) {
    await update(ctx, ctx.args[0]!, { activeTimelineId: ctx.args[1]! }, "switched");
  },
};

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree => typeof value === "object" && value !== null && !Array.isArray(value);

/** `[dotted key, value]` of every leaf of a settings object. */
function leaves(tree: Tree, prefix = ""): [string, unknown][] {
  return Object.entries(tree).flatMap(([key, value]) => (isTree(value) && Object.keys(value).length > 0 ? leaves(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value] as [string, unknown]]));
}

function pathValue(tree: Tree, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => (isTree(node) ? node[part] : undefined), tree);
}

/** `from` with the keys of `over` laid on it, objects merged key by key. */
function merged(from: Tree, over: Tree): Tree {
  const result: Tree = { ...from };
  for (const [key, value] of Object.entries(over)) {
    const base = result[key];
    result[key] = isTree(base) && isTree(value) ? merged(base, value) : value;
  }
  return result;
}

const settingsShow: Command = {
  path: ["sessions", "settings", "show"],
  summary: "A session's own settings, or with --effective what it runs with and where each setting comes from",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("version", "number", "The session's own layer at this version (the latest when omitted)", { value: "<n>" }),
    flag("effective", "boolean", "Show every setting the session runs with, with its source layer"),
    flag("key", "string", "Only this dotted key (looked up in the effective settings)", { value: "<key>" }),
  ],
  examples: ["agha sessions settings show ses_1 --effective", "agha sessions settings show ses_1 --key agent.budget.maxSteps"],
  async run(ctx) {
    const version = ctx.flags.number("version");
    const got = await ctx.client.sessions.settings.get({ sessionId: ctx.args[0]!, ...(version === undefined ? {} : { version }) });
    const view = got.settings;
    const key = ctx.flags.string("key");
    ctx.print(got, () => {
      const sources = view.sources as Record<string, string>;
      if (key !== undefined) {
        const value = pathValue(view.effective as Tree, key);
        return value === undefined ? `${key} is not set` : `${key} = ${shorten(JSON.stringify(value), 200)}${sources[key] === undefined ? "" : ` (${sources[key]})`}`;
      }
      const head = renderPairs([
        ["session", view.sessionId],
        ["type", view.sessionType],
        ["version", view.version],
        ["type version", view.typeVersion],
      ]);
      const effective = ctx.flags.bool("effective");
      const rows = leaves((effective ? view.effective : view.config) as Tree).map(([k, v]) => (effective ? [k, shorten(JSON.stringify(v), 80), sources[k] ?? "-"] : [k, shorten(JSON.stringify(v), 80)]));
      return [head, "", rows.length === 0 ? "no settings of its own" : renderTable(effective ? ["key", "value", "source"] : ["key", "value"], rows)].join("\n");
    });
  },
};

const settingsSet: Command = {
  path: ["sessions", "settings", "set"],
  summary: "Write a new version of a session's own settings: merged over the latest, or replacing it with --replace",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("set", "list", "A setting as dotted.key=value (a value is JSON when it reads as JSON, else text); repeatable", { value: "<k=v>" }),
    flag("unset", "list", "Reset a dotted key to inherit (repeatable)", { value: "<key>" }),
    flag("replace", "boolean", "The new version is exactly what is given: everything else resets"),
    flag("expected-version", "number", "Refuse the write when the session's settings are no longer at this version (0 for none)", { value: "<n>" }),
    IN_FLAG,
  ],
  examples: ["agha sessions settings set ses_1 --set generation.text.temperature=0.2 --unset agent.budget.maxSteps", "agha sessions settings set ses_1 --in settings.json --replace --expected-version 3"],
  async run(ctx) {
    const source = ctx.flags.string("in");
    const unset = ctx.flags.list("unset");
    const version = ctx.flags.number("expected-version");
    if (version !== undefined && (!Number.isInteger(version) || version < 0)) {
      throw new UsageError("--expected-version is a whole number of 0 or more");
    }
    let config: Tree = {};
    if (source !== undefined) {
      const body = await readJsonInput(ctx.io, source);
      if (!isTree(body)) {
        throw new UsageError("--in needs a JSON object of settings");
      }
      config = body;
    }
    config = merged(config, settingsOf(ctx.flags.list("set"), undefined, undefined) ?? {});
    if (Object.keys(config).length === 0 && unset.length === 0 && !ctx.flags.bool("replace")) {
      throw new UsageError("nothing to change: pass --set, --unset or --in");
    }
    const result = await ctx.client.sessions.settings.update({
      sessionId: ctx.args[0]!,
      ...(Object.keys(config).length === 0 ? {} : { config }),
      ...(ctx.flags.bool("replace") ? { replace: true } : {}),
      ...(unset.length === 0 ? {} : { unset }),
      ...(version === undefined ? {} : { expectedVersion: version }),
    });
    ctx.print(result, () => (result.changed ? `settings of ${ctx.args[0]!} are now version ${result.settings.version}` : `settings of ${ctx.args[0]!} unchanged (version ${result.settings.version})`));
  },
};

type Binding = Awaited<ReturnType<AgentClient["sessions"]["agent"]["get"]>>["binding"];

const bindingPairs = (binding: NonNullable<Binding>): string =>
  renderPairs([
    ["agent", binding.agentId],
    ["revision", binding.agentRevision],
    ["role", binding.role],
    ["bound", binding.boundAt],
    ["bound by", binding.boundBy],
    ["ended", binding.endedAt],
  ]);

const agentShow: Command = {
  path: ["sessions", "agent", "show"],
  summary: "The catalogue agent a session is bound to",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions agent show ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.agent.get({ sessionId: ctx.args[0]! });
    ctx.print(got, () => (got.binding === null ? "no agent bound: the session runs as the host's agent" : bindingPairs(got.binding)));
  },
};

const agentBind: Command = {
  path: ["sessions", "agent", "bind"],
  summary: "Bind a session to a catalogue agent from its next turn (the agent is its slug, or <bundle>:<slug>)",
  usage: "<session-id> <agent>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha sessions agent bind ses_1 reviewer"],
  async run(ctx) {
    const got = await ctx.client.sessions.agent.bind({ sessionId: ctx.args[0]!, agent: ctx.args[1]! });
    ctx.print(got, () => `bound ${ctx.args[0]!} to ${got.binding.agentId}${got.previous === null ? "" : ` (replaced ${got.previous.agentId})`}`);
  },
};

const agentUnbind: Command = {
  path: ["sessions", "agent", "unbind"],
  summary: "End the binding: the session runs as the host's agent from its next turn",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions agent unbind ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.agent.unbind({ sessionId: ctx.args[0]! });
    ctx.print(got, () => (got.unbound ? `unbound ${ctx.args[0]!}${got.previous === null ? "" : ` from ${got.previous.agentId}`}` : "nothing was bound"));
  },
};

const projectUnbind: Command = {
  path: ["sessions", "project", "unbind"],
  summary: "Clear the task folder of a session: it stays in its project and works in the project root from its next turn",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions project unbind ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.project.unbind({ sessionId: ctx.args[0]! });
    ctx.print(got, () => `unbound the task folder of ${ctx.args[0]!}${got.project === null ? "" : ` (project ${got.project.slug})`}`);
  },
};

const agentHistory: Command = {
  path: ["sessions", "agent", "history"],
  summary: "Every agent binding of a session, newest first",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions agent history ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.agent.history({ sessionId: ctx.args[0]! });
    ctx.print(got, () => orNone(renderTable(["agent", "revision", "role", "bound", "ended"], got.items.map((b) => [b.agentId, shorten(b.agentRevision, 12), b.role, b.boundAt, b.endedAt])), got.items.length, "bindings"));
  },
};

const children: Command = {
  path: ["sessions", "children"],
  summary: "The sub-agent sessions a session started, oldest first, with the state of their work",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("turn", "string", "Only the sessions started by this turn", { value: "<turn-id>" })],
  examples: ["agha sessions children ses_1 --turn trn_3"],
  async run(ctx) {
    const turn = ctx.flags.string("turn");
    const got = await ctx.client.sessions.children({ sessionId: ctx.args[0]!, ...(turn === undefined ? {} : { turnId: turn }) });
    ctx.print(got, () =>
      orNone(
        renderTable(
          ["id", "turn state", "turns", "tokens", "cost", "children", "approvals", "title"],
          got.items.map((c) => [c.id, c.turnState, c.turnCount, c.totalTokens, c.costUsd, c.childCount, c.pendingApprovals, shorten(c.title, 40)]),
        ),
        got.items.length,
        "sub-agent sessions",
      ),
    );
  },
};

const delegates: Command = {
  path: ["sessions", "delegates"],
  summary: "The delegates of a chat or of a whole project, oldest first, with the state of their work and their task",
  usage: "[<session-id>]",
  min: 0,
  max: 1,
  client: true,
  flags: [flag("project", "string", "Every chat of this project (id) instead of one chat", { value: "<project-id>" })],
  examples: ["agha sessions delegates ses_1", "agha sessions delegates --project prj_1 --json"],
  async run(ctx) {
    const project = ctx.flags.string("project");
    const chat = ctx.args[0];
    if ((chat === undefined) === (project === undefined)) {
      throw new UsageError("give a session id or --project, not both and not neither");
    }
    const got = await ctx.client.sessions.delegates({ ...(chat === undefined ? {} : { sessionId: chat }), ...(project === undefined ? {} : { projectId: project }) });
    ctx.print(got, () =>
      orNone(
        renderTable(
          ["id", "parent", "state", "turn state", "approvals", "task"],
          got.items.map((d) => [d.id, d.parentSessionId, d.agentStateCause === null ? d.agentState : `${d.agentState} (${d.agentStateCause})`, d.turnState, d.pendingApprovals, shorten(d.task, 50)]),
        ),
        got.items.length,
        "delegates",
      ),
    );
  },
};

const attention: Command = {
  path: ["sessions", "attention"],
  summary: "The attention tier of each session (needs_input, recently_done, working, stale, idle), as Smart sort orders them",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("project", "string", "Only the sessions of this project (id)", { value: "<project-id>" })],
  examples: ["agha sessions attention", "agha sessions attention --project prj_1 --json"],
  async run(ctx) {
    const project = ctx.flags.string("project");
    const got = await ctx.client.sessions.attention(project === undefined ? {} : { projectId: project });
    ctx.print(got, () =>
      orNone(
        renderTable(
          ["session", "tier", "restored", "stamped", "last activity"],
          got.items.map((i) => [i.sessionId, i.tier, i.restored ? "yes" : "no", i.stampedAt, i.lastActivityAt]),
        ),
        got.items.length,
        "sessions",
      ),
    );
  },
};

const seen: Command = {
  path: ["sessions", "seen"],
  summary: "Mark a session as seen by you now (a delegate that is done becomes idle for you)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions seen ses_3"],
  async run(ctx) {
    const got = await ctx.client.sessions.markSeen({ sessionId: ctx.args[0]! });
    ctx.print(got, () => `seen ${got.sessionId} at ${got.viewedAt}`);
  },
};

const summaries: Command = {
  path: ["sessions", "summaries"],
  summary: "The summaries of a timeline, newest revision first",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("timeline", "string", "Read this timeline", { value: "<id>" })],
  examples: ["agha sessions summaries ses_1"],
  async run(ctx) {
    const timeline = ctx.flags.string("timeline");
    const got = await ctx.client.sessions.summaries.list({ sessionId: ctx.args[0]!, ...(timeline === undefined ? {} : { timelineId: timeline }) });
    ctx.print(got, () =>
      orNone(
        renderTable(
          ["id", "rev", "trigger", "through", "turns", "tokens", "content"],
          got.items.map((s) => [s.id, s.revision, s.trigger, s.throughTurnId, s.turnsCovered, s.tokenCount, shorten(s.content, 60)]),
        ),
        got.items.length,
        "summaries",
      ),
    );
  },
};

const context: Command = {
  path: ["sessions", "context"],
  summary: "How much of the model's window the context of a timeline takes now, part by part (an estimate)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("timeline", "string", "Measure this timeline", { value: "<id>" })],
  examples: ["agha sessions context ses_1"],
  async run(ctx) {
    const timeline = ctx.flags.string("timeline");
    const got = await ctx.client.sessions.context.measure({ sessionId: ctx.args[0]!, ...(timeline === undefined ? {} : { timelineId: timeline }) });
    ctx.print(got, () =>
      [
        renderPairs([
          ["timeline", got.timelineId],
          ["model", got.model],
          ["source", got.source],
          ["tokens", `${got.totalTokens}${got.reported ? " (reported by the provider)" : " (estimated)"}`],
          ["input cost", got.inputCostUsd],
        ]),
        "",
        orNone(renderTable(["kind", "name", "tokens", "cost"], got.components.map((c) => [c.kind, c.name, c.tokens, c.costUsd])), got.components.length, "components"),
      ].join("\n"),
    );
  },
};

const usage: Command = {
  path: ["sessions", "usage"],
  summary: "Turns, tokens and cost over every turn on every branch of a session",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions usage ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.usage({ sessionId: ctx.args[0]! });
    ctx.print(got, () =>
      renderPairs([
        ["turns", got.turns],
        ["tokens", got.tokens],
        ["input", got.inputTokens],
        ["output", got.outputTokens],
        ["cache read", got.cacheReadTokens],
        ["cache write", got.cacheWriteTokens],
        ["cost", got.costUsd],
        ["unpriced turns", got.unpricedTurns],
      ]),
    );
  },
};

const workspace: Command = {
  path: ["sessions", "workspace"],
  summary: "The working folder of a session: where its file tools work",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions workspace ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.workspace.get({ sessionId: ctx.args[0]! });
    ctx.print(got, () =>
      renderPairs([
        ["path", got.path],
        ["exists", got.exists],
      ]),
    );
  },
};

const projectCommand: Command = {
  path: ["sessions", "project"],
  summary: "The project a session works in and its task folder",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions project ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.project.get({ sessionId: ctx.args[0]! });
    ctx.print(got, () =>
      renderPairs([
        ["project", got.project === null ? null : `${got.project.slug} (${got.project.id})`],
        ["kind", got.project?.kind ?? null],
        ["workspace", got.workspace],
        ["writer", got.writer !== null && got.writer !== ctx.args[0] ? got.writer : null],
      ]),
    );
  },
};

const timelines: Command = {
  path: ["sessions", "timelines"],
  summary: "The root timeline and each branch of a session, oldest first; * marks the active one",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions timelines ses_1"],
  async run(ctx) {
    const got = await ctx.client.sessions.timelines({ sessionId: ctx.args[0]! });
    ctx.print(got, () =>
      orNone(
        renderTable(
          ["", "id", "parent", "branched from", "reason", "created"],
          got.items.map((t) => [t.id === got.activeTimelineId ? "*" : "", t.id, t.parentTimelineId, t.branchedFromTurnId, t.branchReason, t.createdAt]),
        ),
        got.items.length,
        "timelines",
      ),
    );
  },
};

const FOLLOW_FLAGS = [
  flag("timeline", "string", "Run on this timeline", { value: "<id>" }),
  flag("instructions", "string", "Extra instructions for this run", { value: "<text>" }),
  flag("no-follow", "boolean", "Print the new turn id and return without following it"),
  flag("yes", "boolean", "Approve every tool call without asking (same as --on-approval yes)", { short: "y" }),
  flag("on-approval", "string", "When the turn asks: ask (terminal), yes, no, fail (cancel the turn, exit 10) or wait", { value: "<mode>" }),
];

/** Follows the turn a regenerate or an edit started (or only prints its id), and gives the exit code of the turn. */
async function followNew(ctx: Context, sessionId: string, result: { readonly turn: { readonly id: string }; readonly timeline: { readonly id: string } }): Promise<number> {
  if (ctx.flags.bool("no-follow")) {
    ctx.print(result, () => result.turn.id);
    return EXIT.ok;
  }
  ctx.note(`turn ${result.turn.id} on timeline ${result.timeline.id}`);
  const outcome: TurnResult = await followTurn(ctx, sessionId, result.turn.id, { onApproval: approvalPolicy(ctx.flags, ctx.io) });
  return outcome.unanswered ? EXIT.approvalUnanswered : turnSucceeded(outcome) ? EXIT.ok : EXIT.turnFailed;
}

const regenerate: Command = {
  path: ["sessions", "regenerate"],
  summary: "Run a turn again on a new timeline (the last turn by default) and follow it",
  usage: "<session-id> [turn-id]",
  min: 1,
  max: 2,
  client: true,
  flags: FOLLOW_FLAGS,
  examples: ["agha sessions regenerate ses_1", "agha sessions regenerate ses_1 trn_2 --instructions \"shorter\" --no-follow"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const timeline = ctx.flags.string("timeline");
    const instructions = ctx.flags.string("instructions");
    approvalPolicy(ctx.flags, ctx.io);
    let turnId = ctx.args[1];
    if (turnId === undefined) {
      const got = await ctx.client.sessions.get({ sessionId });
      if (got.head === null) {
        throw new UsageError("the session has no turn to run again");
      }
      turnId = got.head.id;
    }
    const result = await ctx.client.sessions.regenerate({
      sessionId,
      turnId,
      ...(timeline === undefined ? {} : { timelineId: timeline }),
      ...(instructions === undefined ? {} : { instructions }),
    });
    return followNew(ctx, sessionId, result);
  },
};

const edit: Command = {
  path: ["sessions", "edit"],
  summary: "Replace the user message of a turn and run it again on a new timeline (the message is - for standard input)",
  usage: "<session-id> <turn-id> <message|->",
  min: 3,
  max: 3,
  client: true,
  flags: FOLLOW_FLAGS,
  examples: ['agha sessions edit ses_1 trn_2 "Say it in one line"', "echo 'a better question' | agha sessions edit ses_1 trn_2 - --no-follow"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const timeline = ctx.flags.string("timeline");
    const instructions = ctx.flags.string("instructions");
    approvalPolicy(ctx.flags, ctx.io);
    const message = ctx.args[2]! === "-" ? (await readInput(ctx.io, "-")).trim() : ctx.args[2]!;
    if (message === "") {
      throw new UsageError("the new message is empty");
    }
    const result = await ctx.client.sessions.editAndRegenerate({
      sessionId,
      turnId: ctx.args[1]!,
      message,
      ...(timeline === undefined ? {} : { timelineId: timeline }),
      ...(instructions === undefined ? {} : { instructions }),
    });
    return followNew(ctx, sessionId, result);
  },
};

const rm: Command = {
  path: ["sessions", "rm"],
  summary: "Delete a session with its sub-agent sessions, facts and files",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha sessions rm ses_1 --yes"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`delete session ${sessionId} and everything under it? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not deleted: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.sessions.delete({ sessionId });
    ctx.print(result, () => `deleted ${sessionId}${result.forksDetached > 0 ? ` (${result.forksDetached} forks detached)` : ""}`);
  },
};

const branch: Command = {
  path: ["sessions", "branch"],
  summary: "A new session branched from the final answer of a turn (find message ids with `sessions show --transcript`)",
  usage: "<session-id> <message-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("title", "string", "Title of the new session", { value: "<title>" }), flag("timeline", "string", "Branch from this timeline", { value: "<id>" })],
  examples: ["agha sessions branch ses_1 msg_4 --title \"Try B\""],
  async run(ctx) {
    const title = ctx.flags.string("title");
    const timeline = ctx.flags.string("timeline");
    const result = await ctx.client.sessions.branchFromMessage({
      sessionId: ctx.args[0]!,
      messageId: ctx.args[1]!,
      ...(title === undefined ? {} : { title }),
      ...(timeline === undefined ? {} : { timelineId: timeline }),
    });
    ctx.print(result, () => `branched ${result.session.id} (${result.copiedTurns} turns copied)`);
  },
};

const exportCommand: Command = {
  path: ["sessions", "export"],
  summary: "Write the transcript of a session into its working folder (never over a file that is there)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("format", "string", "markdown (the default) or json", { value: "<format>" }),
    flag("name", "string", "A plain file name, never a path", { value: "<name>" }),
    flag("timeline", "string", "Export this timeline", { value: "<id>" }),
  ],
  examples: ["agha sessions export ses_1 --format json --name plan.json"],
  async run(ctx) {
    const format = ctx.flags.string("format");
    if (format !== undefined && format !== "markdown" && format !== "json") {
      throw new UsageError("--format is markdown or json");
    }
    const name = ctx.flags.string("name");
    const timeline = ctx.flags.string("timeline");
    const result = await ctx.client.sessions.export({
      sessionId: ctx.args[0]!,
      ...(format === undefined ? {} : { format }),
      ...(name === undefined ? {} : { name }),
      ...(timeline === undefined ? {} : { timelineId: timeline }),
    });
    ctx.print(result, () => `exported ${result.bytes} bytes to ${result.path}`);
  },
};

const RUN_STATUSES: readonly string[] = ["ok", "failed", "skipped", "escalated"];

const operationsList: Command = {
  path: ["sessions", "operations", "list"],
  summary: "The runs of the operations of a session (title, memory, decisions, permission, summaries), newest first",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("aspect", "string", "Only this aspect", { value: "<aspect>" }),
    flag("operation", "string", "Only this operation id (see `operations catalogue`)", { value: "<id>" }),
    flag("status", "string", "ok, failed, skipped or escalated", { value: "<status>" }),
    flag("turn", "string", "Only the runs of this turn", { value: "<turn-id>" }),
    ...PAGE_FLAGS,
  ],
  examples: ["agha sessions operations list ses_1 --status failed --all"],
  async run(ctx) {
    const aspect = ctx.flags.string("aspect");
    const operation = ctx.flags.string("operation");
    const status = ctx.flags.string("status");
    const turn = ctx.flags.string("turn");
    if (status !== undefined && !RUN_STATUSES.includes(status)) {
      throw new UsageError(`--status is one of ${RUN_STATUSES.join(", ")}`);
    }
    const page = await paged(ctx, (extra) =>
      ctx.client.sessions.operations.list({
        sessionId: ctx.args[0]!,
        ...(aspect === undefined ? {} : { aspect }),
        ...(operation === undefined ? {} : { operation }),
        ...(status === undefined ? {} : { status: status as "ok" }),
        ...(turn === undefined ? {} : { turnId: turn }),
        ...extra,
      }),
    );
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["id", "operation", "status", "trigger", "attempts", "tokens", "cost", "started"],
          page.items.map((r) => [r.id, r.operation, r.status, r.trigger, r.attemptCount, r.usage.totalTokens, r.costUsd, r.startedAt]),
        ),
        page.items.length,
        "operation runs",
      ),
    );
  },
};

const operationsGet: Command = {
  path: ["sessions", "operations", "get"],
  summary: "One run of an operation with its attempts, in the order the executor chain tried them",
  usage: "<session-id> <run-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha sessions operations get ses_1 run_2"],
  async run(ctx) {
    const run = await ctx.client.sessions.operations.get({ sessionId: ctx.args[0]!, runId: ctx.args[1]! });
    ctx.print(run, () => {
      const head = renderPairs([
        ["id", run.id],
        ["operation", run.operation],
        ["status", run.skipReason === null ? run.status : `${run.status} (${run.skipReason})`],
        ["trigger", run.trigger],
        ["decided by", run.decidedBy],
        ["turn", run.turnId],
        ["tokens", run.usage.totalTokens],
        ["cost", run.costUsd],
        ["started", run.startedAt],
        ["finished", run.finishedAt],
      ]);
      const attempts = renderTable(
        ["n", "endpoint", "model", "status", "confidence", "tokens", "cost", "error"],
        run.attempts.map((a) => [a.n, a.endpoint, a.model, a.status, a.confidence, a.usage.totalTokens, a.costUsd, a.errorType]),
      );
      return run.attempts.length === 0 ? head : [head, "", attempts].join("\n");
    });
  },
};

const operationsRun: Command = {
  path: ["sessions", "operations", "run"],
  summary: "Run an operation now, by its id from `operations catalogue` (a title redo and a compaction are runs too); the server checks the id",
  usage: "<session-id> <operation>",
  min: 2,
  max: 2,
  client: true,
  flags: [
    flag("title", "string", "A title of your own: recorded as a run of the person, no model is called", { value: "<title>" }),
    flag("guidance", "string", "What the operation should keep or focus on", { value: "<text>" }),
    flag("timeline", "string", "Run on this timeline", { value: "<id>" }),
  ],
  examples: ["agha sessions operations run ses_1 op_summarize --guidance \"keep the decisions\""],
  async run(ctx) {
    const title = ctx.flags.string("title");
    const guidance = ctx.flags.string("guidance");
    const timeline = ctx.flags.string("timeline");
    const input = { ...(title === undefined ? {} : { title }), ...(guidance === undefined ? {} : { guidance }) };
    const result = await ctx.client.sessions.operations.run({
      sessionId: ctx.args[0]!,
      operation: ctx.args[1]!,
      ...(timeline === undefined ? {} : { timelineId: timeline }),
      ...(Object.keys(input).length === 0 ? {} : { input }),
    });
    ctx.print(result, () => `${result.run.operation} ${result.run.status} (run ${result.run.id}, ${result.run.attemptCount} attempts)`);
  },
};

const settingsVersions: Command = {
  path: ["sessions", "settings", "versions"],
  summary: "Every version of a session's own settings, newest first",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions settings versions ses_1"],
  async run(ctx) {
    const result = await ctx.client.sessions.settings.versions({ sessionId: ctx.args[0]! });
    ctx.print(result, () => orNone(renderTable(["version", "created", "by"], result.items.map((s) => [s.version, s.createdAt, s.createdBy])), result.items.length, "versions"));
  },
};

const settingsDiff: Command = {
  path: ["sessions", "settings", "diff"],
  summary: "What changed between two versions of a session's own settings (the latest against the one before when no version is given)",
  usage: "<session-id> [<from> [<to>]]",
  min: 1,
  max: 3,
  client: true,
  flags: [],
  examples: ["agha sessions settings diff ses_1", "agha sessions settings diff ses_1 1 3 --json"],
  async run(ctx) {
    const result = await ctx.client.sessions.settings.diff({ sessionId: ctx.args[0]!, ...versionArgs(ctx.args.slice(1)) });
    ctx.print(result, () => renderDiff(result));
  },
};

const settingsRestore: Command = {
  path: ["sessions", "settings", "restore"],
  summary: "Put an old version of a session's own settings back as a new version",
  usage: "<session-id> <version>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" }), flag("expected-version", "number", "Refuse when the latest version is not this one (0 for none)", { value: "<n>" })],
  examples: ["agha sessions settings restore ses_1 2 --yes", "agha sessions settings restore ses_1 2 --yes --expected-version 3"],
  async run(ctx) {
    const version = versionArgs([ctx.args[1]!]).from!;
    await confirm(ctx, `Restore settings of ${ctx.args[0]} to version ${version}?`, "restore declined");
    const expectedVersion = ctx.flags.number("expected-version");
    const result = await ctx.client.sessions.settings.restore({ sessionId: ctx.args[0]!, version, ...(expectedVersion === undefined ? {} : { expectedVersion }) });
    ctx.print(result, () => (result.changed ? `settings of ${ctx.args[0]!} are now version ${result.settings.version}` : `settings of ${ctx.args[0]!} unchanged (version ${result.settings.version})`));
  },
};

export const SESSION_COMMANDS: readonly Command[] = [
  ls,
  newCommand,
  show,
  transcriptCommand,
  updateCommand,
  rename,
  close,
  reopen,
  useTimeline,
  settingsShow,
  settingsSet,
  settingsVersions,
  { ...settingsVersions, path: ["sessions", "settings", "history"] },
  settingsDiff,
  settingsRestore,
  agentShow,
  agentBind,
  agentUnbind,
  projectUnbind,
  agentHistory,
  children,
  delegates,
  attention,
  seen,
  summaries,
  context,
  usage,
  workspace,
  projectCommand,
  timelines,
  regenerate,
  edit,
  rm,
  branch,
  exportCommand,
  operationsList,
  operationsGet,
  operationsRun,
];
