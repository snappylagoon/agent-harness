/**
 * `events tail`: the event log of the host (docs/EVENT_BUS.md). It follows `events.subscribe` (one line per event: seq, time, type, subject), or with
 * `--once` / `--limit` reads one page with `events.read` and ends. `--type` is a topic pattern (repeatable; `*` is one word, `**` the rest; default `**`),
 * `--after` a seq to continue after. A dropped connection reopens the stream after the last seq. A `{ kind: "gap", floor, head }` item says events were
 * lost (the cursor was older than the log keeps): it prints a line telling you to refetch from a list call and continue after `head`.
 * Needs the scope events:read.
 */
import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { renderTable } from "../Format";
import { WATCH_FLAGS, watch } from "../Watch";
import type { WatchEvent } from "../Watch";

/** `events.read` pages this long unless `--limit` says otherwise. */
export const DEFAULT_PAGE = 100;

type Item = { readonly kind?: string; readonly floor?: number; readonly head?: number; readonly seq?: number; readonly time?: string; readonly type?: string; readonly subject?: string | null };

/** The line for one event, or for the gap marker. */
export const eventLine = (event: unknown): string => {
  const e = event as Item;
  if (e.kind === "gap") {
    return `gap: events up to ${e.floor === undefined ? "?" : e.floor - 1} were dropped (log now ${e.floor}..${e.head}); refetch what you show and continue after ${e.head}`;
  }
  return `${e.seq}  ${e.time}  ${e.type}  ${e.subject ?? "-"}`;
};

/** `--after <seq>`: a whole number, 0 or more. */
function afterOf(ctx: Context): number | undefined {
  const after = ctx.flags.number("after");
  if (after !== undefined && (!Number.isInteger(after) || after < 0)) {
    throw new UsageError("--after is the seq of an event, a whole number, 0 or more");
  }
  return after;
}

const eventsTail: Command = {
  path: ["events", "tail"],
  summary: "Follow the stored events of the host by type pattern (seq, time, type, subject); --once or --limit reads one page and ends. Needs the scope events:read",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("type", "list", "A topic pattern: words, `*` for one word, `**` for the rest (repeatable; default **)", { value: "<pattern>" }),
    flag("after", "number", "Continue after this seq (follow: replay what came after it; default live only)", { value: "<seq>" }),
    flag("once", "boolean", "Read one page with events.read and end"),
    flag("limit", "number", `Events per page, 1 to 500 (default ${DEFAULT_PAGE}); implies --once`, { value: "<n>" }),
    ...WATCH_FLAGS,
  ],
  examples: ["agha events tail", "agha events tail --type 'turn.*' --type approval.**", "agha events tail --once --after 120 --limit 50 --json"],
  async run(ctx) {
    const types = ctx.flags.list("type");
    const patterns = types.length === 0 ? ["**"] : types;
    const after = afterOf(ctx);
    const limit = ctx.flags.number("limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
      throw new UsageError("--limit is a whole number from 1 to 500");
    }
    if (ctx.flags.bool("once") || limit !== undefined) {
      const page = await ctx.client.events.read({ types: patterns, after: after ?? 0, limit: limit ?? DEFAULT_PAGE });
      ctx.print(page, () => {
        const note = page.floor > (after ?? 0) + 1 && page.events.length > 0 ? `events before ${page.floor} are no longer kept\n` : "";
        return `${note}${renderTable(["seq", "time", "type", "subject"], page.events.map((event) => [String(event.seq), event.time, event.type, event.subject ?? "-"]))}\nhead ${page.head}`;
      });
      return EXIT.ok;
    }
    const attempts = ctx.flags.bool("no-reconnect") ? 0 : (ctx.flags.number("reconnect-attempts") ?? 3);
    async function* follow(cursor: string | null): AsyncGenerator<WatchEvent> {
      const resume = cursor ?? (after === undefined || after === 0 ? undefined : String(after));
      const stream = ctx.client.events.subscribe({ types: patterns, ...(resume === undefined ? {} : { after: resume }) });
      try {
        for await (const event of stream) {
          yield { cursor: stream.cursor, event };
        }
      } finally {
        await stream.close();
      }
    }
    return await watch(ctx, follow, { human: eventLine, reconnectAttempts: attempts, onReconnect: "connection lost, reconnecting after the last seq" });
  },
};

export const EVENTS_COMMANDS: readonly Command[] = [eventsTail];
