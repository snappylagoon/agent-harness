import { HistorySource, SearchMode, TimelineScope } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, shorten } from "../Format";

const SEARCH_MODES = SearchMode.options;
type Mode = (typeof SEARCH_MODES)[number];
const EDGES = ["first", "last"] as const;
const ANY_ALL = ["any", "all"] as const;

/** A flag value that must be one of `options`; a usage error names them otherwise. */
function oneOf<T extends string>(name: string, value: string | undefined, options: readonly T[]): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  const found = options.find((option) => option === value);
  if (found === undefined) {
    throw new UsageError(`--${name} is one of ${options.join(", ")}`);
  }
  return found;
}

function modeOf(value: string | undefined): Mode | undefined {
  return oneOf("mode", value, SEARCH_MODES);
}

/** `--label k=v` (repeatable) into the wire record; values of one key accumulate. */
function labelsOf(values: readonly string[]): Record<string, string[]> | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const labels: Record<string, string[]> = {};
  for (const value of values) {
    const at = value.indexOf("=");
    if (at < 1) {
      throw new UsageError(`--label is key=value, not "${value}"`);
    }
    (labels[value.slice(0, at)] ??= []).push(value.slice(at + 1));
  }
  return labels;
}

function minRelevanceOf(value: string | undefined): number | "auto" | undefined {
  if (value === undefined || value === "auto") {
    return value;
  }
  const number = Number(value);
  if (value.trim() === "" || !Number.isFinite(number)) {
    throw new UsageError("--min-relevance is a number or auto");
  }
  return number;
}

/** A usage error when a flag of the other mode is given. */
function refuse(ctx: Context, names: readonly string[], why: string): void {
  const given = names.find((name) => ctx.flags.has(name));
  if (given !== undefined) {
    throw new UsageError(`--${given} ${why}`);
  }
}

const list = <K extends string>(key: K, values: readonly string[]): { [P in K]?: string[] } => (values.length === 0 ? {} : ({ [key]: [...values] } as { [P in K]: string[] }));

const HISTORY_ONLY = ["source", "edge", "label", "until", "exclude-session", "timeline"];
const MEMORY_ONLY = ["kind", "tag", "tags-mode", "keyword", "keywords-mode", "include-superseded", "min-relevance", "session", "agent", "team"];

const search: Command = {
  path: ["search"],
  summary: "Search the history of your sessions and their files (or, with --memory, the facts)",
  usage: "<query>",
  min: 1,
  max: Infinity,
  client: true,
  flags: [
    flag("memory", "boolean", "Search the memory facts instead of the history"),
    flag("mode", "string", `One of ${SEARCH_MODES.join(", ")} (default: hybrid with an embedding, else keyword). grep takes a regex, glob a path pattern`, { value: "<mode>" }),
    flag("limit", "number", "How many hits (default 20)", { value: "<n>" }),
    flag("since", "string", "Only from this instant on (ISO 8601)", { value: "<time>" }),
    flag("session-type", "list", "Only sessions of this type (repeatable)", { value: "<type>" }),
    flag("timeline", "string", `History: ${TimelineScope.options.join(" or ")} (default active)`, { value: "<scope>" }),
    flag("source", "list", `History: where to look, ${HistorySource.options.join(", ")} (repeatable)`, { value: "<source>" }),
    flag("edge", "string", "History: only the first or last message of a turn", { value: "<edge>" }),
    flag("label", "list", "History: only sessions with this label, key=value (repeatable)", { value: "<k=v>" }),
    flag("until", "string", "History: only up to this instant (ISO 8601)", { value: "<time>" }),
    flag("exclude-session", "list", "History: leave this session out (repeatable)", { value: "<session-id>" }),
    flag("kind", "list", "Memory: only facts of this kind (repeatable)", { value: "<kind>" }),
    flag("tag", "list", "Memory: only facts with this tag (repeatable, at most 12)", { value: "<tag>" }),
    flag("tags-mode", "string", "Memory: any or all of the tags (default any)", { value: "<mode>" }),
    flag("keyword", "list", "Memory: a keyword (repeatable, at most 20)", { value: "<word>" }),
    flag("keywords-mode", "string", "Memory: any or all of the keywords", { value: "<mode>" }),
    flag("include-superseded", "boolean", "Memory: also the facts that were replaced"),
    flag("min-relevance", "string", "Memory: drop hits below this relevance, a number or auto", { value: "<n|auto>" }),
    flag("session", "list", "Memory: only facts of this session (repeatable)", { value: "<session-id>" }),
    flag("agent", "list", "Memory: only facts of this agent (repeatable)", { value: "<agent-ref>" }),
    flag("team", "list", "Memory: only facts of this team (repeatable)", { value: "<team-ref>" }),
  ],
  examples: [
    'agha search "quarterly revenue"',
    'agha search --memory "favourite editor"',
    'agha search --mode grep "TODO\\b"',
    'agha search "budget" --source turn_summaries --label team=sales --since 2026-01-01T00:00:00Z',
    'agha search --memory "editor" --kind preference --tag work --min-relevance auto',
  ],
  async run(ctx) {
    const query = ctx.args.join(" ");
    const mode = modeOf(ctx.flags.string("mode"));
    const target = mode === SearchMode.enum.grep ? { pattern: query } : mode === SearchMode.enum.glob ? { glob: query } : null;
    const limit = ctx.flags.number("limit");
    const since = ctx.flags.string("since");
    const common = {
      ...(mode === undefined ? {} : { mode }),
      ...(limit === undefined ? {} : { limit }),
      ...(since === undefined ? {} : { since }),
    };
    const sessionTypes = ctx.flags.list("session-type");
    if (ctx.flags.bool("memory")) {
      refuse(ctx, HISTORY_ONLY, "is a history filter: drop --memory");
      const tagsMode = oneOf("tags-mode", ctx.flags.string("tags-mode"), ANY_ALL);
      const keywordsMode = oneOf("keywords-mode", ctx.flags.string("keywords-mode"), ANY_ALL);
      const minRelevance = minRelevanceOf(ctx.flags.string("min-relevance"));
      const scope = {
        ...list("agentRefs", ctx.flags.list("agent")),
        ...list("sessionTypes", sessionTypes),
        ...list("sessionIds", ctx.flags.list("session")),
        ...list("teamRefs", ctx.flags.list("team")),
      };
      const result = await ctx.client.memory.search({
        ...(target ?? { text: query }),
        ...common,
        ...list("keywords", ctx.flags.list("keyword")),
        ...(keywordsMode === undefined ? {} : { keywordsMode }),
        ...(Object.keys(scope).length === 0 ? {} : { scope }),
        ...list("kinds", ctx.flags.list("kind")),
        ...(ctx.flags.bool("include-superseded") ? { includeSuperseded: true } : {}),
        ...list("tags", ctx.flags.list("tag")),
        ...(tagsMode === undefined ? {} : { tagsMode }),
        ...(minRelevance === undefined ? {} : { minRelevance }),
      });
      ctx.print(result, () =>
        orNone(
          result.hits
            .map((h) => {
              const extra = [h.sources.length > 0 ? `session ${h.sources.join(",")}` : "", h.memory.tags.length > 0 ? `tags ${h.memory.tags.join(",")}` : "", h.memory.origin ? `origin ${h.memory.origin}` : ""].filter((part) => part !== "");
              return `${h.memory.id}  [${h.memory.kind}] ${shorten(h.memory.statement, 140)}${h.relevance === null ? "" : `  (${h.relevance.toFixed(2)})`}${extra.length > 0 ? `\n    ${extra.join("  ")}` : ""}`;
            })
            .join("\n"),
          result.hits.length,
          "memory hits",
        ),
      );
      note(ctx, result.truncated === true ? result.bound : null, result.notice);
      return;
    }
    refuse(ctx, MEMORY_ONLY, "is a memory filter: add --memory");
    const timeline = oneOf("timeline", ctx.flags.string("timeline"), TimelineScope.options);
    const edge = oneOf("edge", ctx.flags.string("edge"), EDGES);
    const sources = ctx.flags.list("source").map((source) => oneOf("source", source, HistorySource.options)!);
    const labels = labelsOf(ctx.flags.list("label"));
    const until = ctx.flags.string("until");
    const result = await ctx.client.history.search({
      ...(target ?? { query }),
      ...common,
      ...(sources.length === 0 ? {} : { sources }),
      ...(edge === undefined ? {} : { edge }),
      ...list("sessionTypes", sessionTypes),
      ...(labels === undefined ? {} : { labels }),
      ...(until === undefined ? {} : { until }),
      ...(timeline === undefined ? {} : { timeline }),
      ...list("excludeSessionIds", ctx.flags.list("exclude-session")),
    });
    ctx.print(result, () => {
      if (result.hits.length === 0) {
        return "no hits";
      }
      return result.hits.map((h) => `${h.path}  ${h.relevance.toFixed(2)}\n    ${shorten(h.snippet, 160)}`).join("\n");
    });
    note(ctx, result.truncated ? result.bound : null, result.notice);
  },
};

/** Tells a person (on standard error) what cut the search short, and the server's notice. */
function note(ctx: Context, bound: { readonly reason: string; readonly limit: number } | null | undefined, notice: string | undefined): void {
  if (ctx.json) {
    return;
  }
  if (bound) {
    ctx.note(`truncated: ${bound.reason} ${bound.limit}`);
  }
  if (notice !== undefined) {
    ctx.note(notice);
  }
}

/** The search commands. */
export const SEARCH_COMMANDS: readonly Command[] = [search];
