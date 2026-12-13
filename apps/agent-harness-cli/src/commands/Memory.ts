import { MemoryLabelPurpose, MemoryVisibility } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { OUT_FLAG, readInput, writeOutput } from "../Input";
import { paged, PAGE_FLAGS } from "../Page";
import { orNone, renderPairs, renderTable, shorten } from "../Format";

const TAGS_MODES = ["any", "all"] as const;
const IMPORT_CHUNK = 500;

/** Asks `question` unless --yes; a refusal is a usage error (exit 2) that names what was not done. */
async function confirm(ctx: Context, question: string, refused: string): Promise<void> {
  if (ctx.flags.bool("yes")) {
    return;
  }
  const answer = await ctx.io.readLine(`${question} [y/N] `);
  if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
    throw new UsageError(`${refused}: pass --yes, or answer y`);
  }
}

const YES = flag("yes", "boolean", "Do not ask", { short: "y" });

function oneOf<T extends string>(name: string, value: string | undefined, options: readonly T[]): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!(options as readonly string[]).includes(value)) {
    throw new UsageError(`--${name} is one of ${options.join(", ")}`);
  }
  return value as T;
}

const memLs: Command = {
  path: ["memory", "ls"],
  summary: "The facts remembered in a session",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("superseded", "boolean", "Also the facts that were replaced"),
    flag("tag", "list", "Only facts with this tag (repeatable)", { value: "<tag>" }),
    flag("tags-mode", "string", "With several --tag: any (default) or all of them", { value: "<any|all>" }),
  ],
  examples: ["agha memory ls ses_1 --tag drink --tag home --tags-mode all"],
  async run(ctx) {
    const tags = ctx.flags.list("tag");
    const tagsMode = oneOf("tags-mode", ctx.flags.string("tags-mode"), TAGS_MODES);
    const page = await ctx.client.memory.facts.list({
      sessionId: ctx.args[0]!,
      includeSuperseded: ctx.flags.bool("superseded"),
      ...(tags.length === 0 ? {} : { tags }),
      ...(tagsMode === undefined ? {} : { tagsMode }),
    });
    ctx.print(page, () => orNone(renderTable(["id", "kind", "tags", "statement"], page.items.map((f) => [f.id, f.kind, f.tags.join(","), shorten(f.statement, 90)])), page.items.length, "facts"));
  },
};

const memGet: Command = {
  path: ["memory", "get"],
  summary: "One fact",
  usage: "<memory-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha memory get mem_1", "agha memory get mem_1 --json"],
  async run(ctx) {
    const { memory: f } = await ctx.client.memory.facts.get({ memoryId: ctx.args[0]! });
    ctx.print(f, () =>
      renderPairs([
        ["id", f.id],
        ["kind", f.kind],
        ["statement", f.statement],
        ["session", f.sessionId],
        ["tags", f.tags.join(", ")],
        ["origin", f.origin],
        ["replaced by", f.supersededBy],
        ["created", f.createdAt],
      ]),
    );
  },
};

const memAdd: Command = {
  path: ["memory", "add"],
  summary: "Remember a fact in a session (the statement from the arguments, or - for standard input)",
  usage: "<session-id> <statement...|->",
  min: 2,
  max: Infinity,
  client: true,
  flags: [flag("kind", "string", "The fact's kind (default fact)", { value: "<kind>" }), flag("timeline", "string", "Remember it on this timeline of the session", { value: "<id>" })],
  examples: ['agha memory add ses_1 "likes tea" --kind preference', "cat note.txt | agha memory add ses_1 -"],
  async run(ctx) {
    const rest = ctx.args.slice(1);
    const statement = rest.length === 1 && rest[0] === "-" ? (await readInput(ctx.io, "-")).replace(/\r?\n$/, "") : rest.join(" ");
    if (statement.trim() === "") {
      throw new UsageError("the statement is empty");
    }
    const timeline = ctx.flags.string("timeline");
    const { memory } = await ctx.client.memory.facts.add({ sessionId: ctx.args[0]!, kind: ctx.flags.string("kind") ?? "fact", statement, ...(timeline === undefined ? {} : { timelineId: timeline }) });
    ctx.print(memory, () => `remembered ${memory.id}`);
  },
};

const memEdit: Command = {
  path: ["memory", "edit"],
  summary: "Change a fact (it is replaced by a new one that keeps the history)",
  usage: "<memory-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("statement", "string", "The new statement", { value: "<text>" }),
    flag("kind", "string", "The new kind", { value: "<kind>" }),
    flag("tag", "list", "The whole tag list (repeatable); none given keeps it", { value: "<tag>" }),
    flag("clear-tags", "boolean", "Take every tag off"),
  ],
  examples: ['agha memory edit mem_1 --statement "likes coffee"', "agha memory edit mem_1 --clear-tags"],
  async run(ctx) {
    const statement = ctx.flags.string("statement");
    const kind = ctx.flags.string("kind");
    const given = ctx.flags.list("tag");
    const clear = ctx.flags.bool("clear-tags");
    if (clear && given.length > 0) {
      throw new UsageError("--clear-tags cannot be combined with --tag");
    }
    if (statement === undefined && kind === undefined && given.length === 0 && !clear) {
      throw new UsageError("nothing to change: give --statement, --kind, --tag or --clear-tags");
    }
    const tags = clear ? [] : given;
    const result = await ctx.client.memory.facts.edit({ memoryId: ctx.args[0]!, ...(statement === undefined ? {} : { statement }), ...(kind === undefined ? {} : { kind }), ...(clear || given.length > 0 ? { tags } : {}) });
    ctx.print(result, () => `${result.replaced} replaced by ${result.memory.id}`);
  },
};

const memRm: Command = {
  path: ["memory", "rm"],
  summary: "Forget a fact",
  usage: "<session-id> <memory-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("history", "boolean", "Also the chain of facts it replaced"), flag("everywhere", "boolean", "Every copy in its sharing boundary, and keep a tombstone"), YES],
  examples: ["agha memory rm ses_1 mem_1 --yes", "agha memory rm ses_1 mem_1 --everywhere"],
  async run(ctx) {
    const memoryId = ctx.args[1]!;
    const scope = ctx.flags.bool("everywhere") ? " everywhere (every copy in its sharing boundary)" : ctx.flags.bool("history") ? " with the facts it replaced" : "";
    await confirm(ctx, `forget fact ${memoryId}${scope}?`, "not removed");
    const result = await ctx.client.memory.facts.remove({ sessionId: ctx.args[0]!, memoryId, withHistory: ctx.flags.bool("history"), everywhere: ctx.flags.bool("everywhere") });
    ctx.print(result, () => `removed ${result.removedIds.length} fact(s): ${result.removedIds.join(", ")}${result.reinstatedIds.length > 0 ? `, reinstated ${result.reinstatedIds.length}` : ""}`);
  },
};

const memHistory: Command = {
  path: ["memory", "history"],
  summary: "A fact's history: what it replaced and its cluster",
  usage: "<memory-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha memory history mem_1"],
  async run(ctx) {
    const result = await ctx.client.memory.facts.history({ memoryId: ctx.args[0]! });
    ctx.print(result, () => renderTable(["id", "created", "statement"], [result.fact, ...result.history].map((f) => [f.id, f.createdAt, shorten(f.statement, 90)])));
  },
};

const memMembers: Command = {
  path: ["memory", "members"],
  summary: "The facts `memory rm --everywhere` would take",
  usage: "<memory-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha memory members mem_1"],
  async run(ctx) {
    const result = await ctx.client.memory.facts.members({ memoryId: ctx.args[0]! });
    ctx.print(result, () => `${orNone(renderTable(["id", "kind", "session", "statement"], result.items.map((f) => [f.id, f.kind, f.sessionId, shorten(f.statement, 90)])), result.items.length, "facts")}\nhidden: ${result.hidden}`);
  },
};

type ImportItem = { externalKey: string; kind: string; statement: string; tags?: string[]; createdAt?: string; supersededByKey?: string };

function text(item: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = item[name];
    if (typeof value === "string") {
      return value;
    }
  }
  return undefined;
}

/** One entry of an import file: the item itself, or a row of `memory export --all` (`{ memory, history }`). */
function importItem(raw: unknown, index: number): ImportItem {
  const fail = (why: string): never => {
    throw new UsageError(`item ${index}: ${why}`);
  };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail("not an object");
  }
  const row = raw as Record<string, unknown>;
  const fromExport = typeof row.memory === "object" && row.memory !== null;
  const item = fromExport ? (row.memory as Record<string, unknown>) : row;
  const externalKey = fromExport ? text(item, "id") : text(item, "externalKey", "external_key");
  const kind = text(item, "kind");
  const statement = text(item, "statement");
  if (externalKey === undefined || externalKey === "") {
    return fail(fromExport ? "memory.id is missing" : "external_key is missing");
  }
  if (kind === undefined || kind === "") {
    return fail("kind is missing");
  }
  if (statement === undefined || statement === "") {
    return fail("statement is missing");
  }
  const out: ImportItem = { externalKey, kind, statement };
  const tags = item.tags;
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) {
      return fail("tags is a list of strings");
    }
    out.tags = tags as string[];
  }
  const createdAt = text(item, "createdAt", "created_at");
  if (createdAt !== undefined) {
    out.createdAt = createdAt;
  }
  const supersededByKey = fromExport ? undefined : text(item, "supersededByKey", "superseded_by_key");
  if (supersededByKey !== undefined) {
    out.supersededByKey = supersededByKey;
  }
  return out;
}

/** A JSON array, `{ items: [...] }`, or JSON lines. */
function importList(body: string, source: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(body);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { items?: unknown }).items)) {
      return (parsed as { items: unknown[] }).items;
    }
    return [parsed];
  } catch {
    // not one document: one JSON value per line
  }
  const lines = body.split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.map((line, i) => {
    try {
      return JSON.parse(line) as unknown;
    } catch (error) {
      throw new UsageError(`${source === "-" ? "standard input" : source} line ${i + 1} is not valid JSON: ${(error as Error).message}`);
    }
  });
}

const memImport: Command = {
  path: ["memory", "import"],
  summary: "Import facts into a session from a JSON array, JSON lines or `memory export --all` output (idempotent on the key)",
  usage: "<session-id> <file|->",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("timeline", "string", "Import onto this timeline of the session", { value: "<id>" })],
  examples: ["agha memory import ses_1 facts.json", "agha memory export --all | agha memory import ses_2 -"],
  async run(ctx) {
    const source = ctx.args[1]!;
    const entries = importList(await readInput(ctx.io, source), source);
    if (entries.length === 0) {
      throw new UsageError("nothing to import: the input has no items");
    }
    const items = entries.map((entry, i) => importItem(entry, i));
    const timeline = ctx.flags.string("timeline");
    const done: { externalKey: string; memory: unknown; created: boolean }[] = [];
    for (let i = 0; i < items.length; i += IMPORT_CHUNK) {
      const result = await ctx.client.memory.facts.import({ sessionId: ctx.args[0]!, ...(timeline === undefined ? {} : { timelineId: timeline }), items: items.slice(i, i + IMPORT_CHUNK) });
      done.push(...result.items);
    }
    const created = done.filter((d) => d.created).length;
    ctx.print({ items: done }, () => `imported ${done.length} (created ${created}, existing ${done.length - created})`);
  },
};

const memTag: Command = {
  path: ["memory", "tag"],
  summary: "Admin: add tags to every fact of some sessions (--tag, or a JSON map session id -> tags from --from)",
  usage: "[<session-id>...]",
  min: 0,
  max: Infinity,
  client: true,
  flags: [
    flag("tag", "list", "A tag to add (repeatable)", { value: "<tag>" }),
    flag("from", "string", "A JSON object of session id -> tags, from a file or - for standard input", { value: "<file|->" }),
  ],
  examples: ["agha memory tag --tag reviewed ses_1 ses_2", "agha memory tag --from tags.json"],
  async run(ctx) {
    const tags = ctx.flags.list("tag");
    const from = ctx.flags.string("from");
    let map: Record<string, string[]>;
    if (from !== undefined) {
      if (tags.length > 0 || ctx.args.length > 0) {
        throw new UsageError("give --from, or --tag with session ids, not both");
      }
      const source = from === "-" ? "standard input" : from;
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readInput(ctx.io, from));
      } catch (error) {
        if (error instanceof UsageError) {
          throw error;
        }
        throw new UsageError(`${source} is not valid JSON: ${(error as Error).message}`);
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.values(parsed).some((v) => !Array.isArray(v) || v.some((t) => typeof t !== "string"))) {
        throw new UsageError(`${source} must be an object of session id -> list of tags`);
      }
      map = parsed as Record<string, string[]>;
    } else {
      if (tags.length === 0 || ctx.args.length === 0) {
        throw new UsageError("give --tag with one or more session ids, or --from <file|->");
      }
      map = Object.fromEntries(ctx.args.map((id) => [id, tags]));
    }
    if (Object.keys(map).length === 0) {
      throw new UsageError("no sessions to tag");
    }
    const result = await ctx.client.memory.admin.tag({ tags: map });
    ctx.print(result, () => `tagged ${result.memories} fact(s) in ${result.sessions} session(s)`);
  },
};

const memExport: Command = {
  path: ["memory", "export"],
  summary: "Admin: export facts (one page as JSON; with --all every page as JSON lines)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("session", "string", "Only this session", { value: "<id>" }),
    flag("agent", "string", "Only this agent reference", { value: "<ref>" }),
    flag("with-history", "boolean", "Include the ids of replaced facts"),
    flag("limit", "number", "Page size (default 200)", { value: "<n>" }),
    flag("cursor", "string", "Continue after this cursor", { value: "<cursor>" }),
    flag("all", "boolean", "Follow the cursor to the end and print one JSON line per fact"),
    OUT_FLAG,
  ],
  examples: ["agha memory export --all --out facts.jsonl", "agha memory export --session ses_1 --limit 50"],
  async run(ctx) {
    const session = ctx.flags.string("session");
    const agent = ctx.flags.string("agent");
    const limit = ctx.flags.number("limit");
    const all = ctx.flags.bool("all");
    let cursor = ctx.flags.string("cursor");
    const fetchPage = () =>
      ctx.client.memory.admin.export({
        withHistory: ctx.flags.bool("with-history"),
        ...(session === undefined ? {} : { sessionId: session }),
        ...(agent === undefined ? {} : { agentRef: agent }),
        ...(limit === undefined ? {} : { limit }),
        ...(cursor === undefined ? {} : { cursor }),
      });
    let page = await fetchPage();
    if (!all) {
      writeOutput(ctx.io, ctx.flags.string("out"), `${JSON.stringify(page, null, 2)}\n`);
      return;
    }
    const items = [...page.items];
    while (page.nextCursor !== null && page.nextCursor !== cursor) {
      cursor = page.nextCursor;
      page = await fetchPage();
      items.push(...page.items);
    }
    const body = ctx.json ? `${JSON.stringify({ items, nextCursor: null }, null, 2)}\n` : items.map((item) => JSON.stringify(item)).join("\n") + (items.length === 0 ? "" : "\n");
    writeOutput(ctx.io, ctx.flags.string("out"), body);
  },
};

const memEmbeddings: Command = {
  path: ["memory", "embeddings"],
  summary: "Admin: how many facts, edges, summaries and file units wait for an embedding",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("max-attempts", "number", "Count as given up after this many attempts (the embedding's own by default)", { value: "<n>" })],
  examples: ["agha memory embeddings --max-attempts 3"],
  async run(ctx) {
    const maxAttempts = ctx.flags.number("max-attempts");
    const status = await ctx.client.memory.admin.embeddings.status({ ...(maxAttempts === undefined ? {} : { maxAttempts }) });
    ctx.print(status, () =>
      renderTable(
        ["kind", "pending", "given up", "embedded"],
        Object.entries(status.kinds).map(([kind, row]) => [kind, row.pending, row.givenUp, row.embedded]),
      ),
    );
  },
};

const tombLs: Command = {
  path: ["memory", "tombstones", "ls"],
  summary: "Admin: the tombstones left by `memory rm --everywhere`",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("agent", "string", "Only this agent reference", { value: "<ref>" }),
    flag("visibility", "string", `Only this visibility (${MemoryVisibility.options.join(", ")})`, { value: "<visibility>" }),
    flag("team", "string", "Only this team reference", { value: "<ref>" }),
    ...PAGE_FLAGS,
  ],
  examples: ["agha memory tombstones ls --agent ag_1 --limit 50", "agha memory tombstones ls --visibility tenant --all"],
  async run(ctx) {
    const agent = ctx.flags.string("agent");
    const team = ctx.flags.string("team");
    const visibility = oneOf("visibility", ctx.flags.string("visibility"), MemoryVisibility.options);
    const page = await paged(ctx, (extra) =>
      ctx.client.memory.admin.tombstones.list({ ...(agent === undefined ? {} : { agentRef: agent }), ...(visibility === undefined ? {} : { visibility }), ...(team === undefined ? {} : { teamRef: team }), ...extra }),
    );
    ctx.print(page, () => orNone(renderTable(["id", "agent", "team", "visibility", "created"], page.items.map((t) => [t.id, t.agentRef, t.teamRef, t.visibility, t.createdAt])), page.items.length, "tombstones"));
  },
};

const tombLift: Command = {
  path: ["memory", "tombstones", "lift"],
  summary: "Admin: lift a tombstone so the fact may be remembered again",
  usage: "<tombstone-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [YES],
  examples: ["agha memory tombstones lift tmb_1 --yes"],
  async run(ctx) {
    await confirm(ctx, `lift tombstone ${ctx.args[0]}? Its statement may be remembered again.`, "not lifted");
    const result = await ctx.client.memory.admin.tombstones.lift({ tombstoneId: ctx.args[0]! });
    ctx.print(result, () => (result.lifted ? `lifted ${ctx.args[0]}` : "nothing to lift"));
  },
};

const labelsLs: Command = {
  path: ["memory", "labels", "ls"],
  summary: "The memory labels (tags and categories) with how many facts carry each",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha memory labels ls"],
  async run(ctx) {
    const result = await ctx.client.memory.labels.list({});
    ctx.print(result, () =>
      orNone(renderTable(["id", "name", "purpose", "system", "usage", "description"], result.items.map((l) => [l.id, l.name, l.purpose, l.system ? "yes" : "no", l.usage, shorten(l.description, 60)])), result.items.length, "labels"),
    );
  },
};

const labelsAdd: Command = {
  path: ["memory", "labels", "add"],
  summary: "Admin: add a label",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("purpose", "string", `${MemoryLabelPurpose.options.join(" or ")}: a category may be a fact's kind, a tag only a tag (the server's default when omitted)`, { value: "<purpose>" }),
    flag("description", "string", "What the label is for", { value: "<text>" }),
  ],
  examples: ['agha memory labels add project.x --purpose category --description "Facts about project X"'],
  async run(ctx) {
    const purpose = oneOf("purpose", ctx.flags.string("purpose"), MemoryLabelPurpose.options);
    const description = ctx.flags.string("description");
    const { label } = await ctx.client.memory.labels.create({ name: ctx.args[0]!, ...(purpose === undefined ? {} : { purpose }), ...(description === undefined ? {} : { description }) });
    ctx.print(label, () => `added ${label.id}  ${label.name} (${label.purpose})`);
  },
};

const labelsEdit: Command = {
  path: ["memory", "labels", "edit"],
  summary: "Admin: rename, re-purpose or describe a label (a rename rewrites the facts that carry it)",
  usage: "<label-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("name", "string", "The new name", { value: "<name>" }),
    flag("purpose", "string", MemoryLabelPurpose.options.join(" or "), { value: "<purpose>" }),
    flag("description", "string", "The new description", { value: "<text>" }),
  ],
  examples: ["agha memory labels edit lbl_1 --name project.y"],
  async run(ctx) {
    const name = ctx.flags.string("name");
    const purpose = oneOf("purpose", ctx.flags.string("purpose"), MemoryLabelPurpose.options);
    const description = ctx.flags.string("description");
    if (name === undefined && purpose === undefined && description === undefined) {
      throw new UsageError("nothing to change: give --name, --purpose or --description");
    }
    const result = await ctx.client.memory.labels.update({ labelId: ctx.args[0]!, ...(name === undefined ? {} : { name }), ...(purpose === undefined ? {} : { purpose }), ...(description === undefined ? {} : { description }) });
    ctx.print(result, () => `updated ${result.label.id}  ${result.label.name} (${result.rewritten} fact(s) rewritten)`);
  },
};

const labelsRm: Command = {
  path: ["memory", "labels", "rm"],
  summary: "Admin: remove a label (while facts carry it, name --reassign-to another or --strip it)",
  usage: "<label-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("reassign-to", "string", "The label the facts that carry it take instead", { value: "<label>" }),
    flag("strip", "boolean", "Take it off the facts' tags"),
    YES,
  ],
  examples: ["agha memory labels rm lbl_1 --strip --yes", "agha memory labels rm lbl_1 --reassign-to project.y"],
  async run(ctx) {
    const reassignTo = ctx.flags.string("reassign-to");
    const strip = ctx.flags.bool("strip");
    if (reassignTo !== undefined && strip) {
      throw new UsageError("give --reassign-to or --strip, not both");
    }
    await confirm(ctx, `remove label ${ctx.args[0]}?`, "not removed");
    const result = await ctx.client.memory.labels.delete({ labelId: ctx.args[0]!, ...(reassignTo === undefined ? {} : { reassignTo }), strip });
    ctx.print(result, () => (result.removed ? `removed ${ctx.args[0]} (${result.rewritten} fact(s) rewritten)` : "nothing removed"));
  },
};

export const MEMORY_COMMANDS: readonly Command[] = [memLs, memGet, memAdd, memEdit, memRm, memHistory, memMembers, memImport, memTag, memExport, memEmbeddings, tombLs, tombLift, labelsLs, labelsAdd, labelsEdit, labelsRm];
