import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { Flags, UsageError } from "./Args";
import type { Command } from "./Command";

/** `@last`: the session id the CLI used or created last; `@last-turn`: the turn id. Kept per profile next to the config file. */
export const LAST_SESSION = "@last";
export const LAST_TURN = "@last-turn";

export type LastIds = { readonly session?: string; readonly turn?: string };

/** The file of one profile, in the folder of the config file. */
export const lastPath = (configFile: string, profile: string | null): string => join(dirname(configFile), `last-${(profile ?? "default").replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);

/** What is stored; a missing or unreadable file is nothing. */
export function readLast(path: string): LastIds {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    const { session, turn } = parsed as Record<string, unknown>;
    return { ...(typeof session === "string" ? { session } : {}), ...(typeof turn === "string" ? { turn } : {}) };
  } catch {
    return {};
  }
}

/** Merges `ids` into the file; a failure to write is ignored (a convenience must not fail a command). */
export function writeLast(path: string, ids: LastIds, explicitConfig: boolean): void {
  if (ids.session === undefined && ids.turn === undefined) {
    return;
  }
  try {
    if (!existsSync(dirname(path))) {
      if (explicitConfig) {
        return;
      }
      mkdirSync(dirname(path), { recursive: true });
    }
    writeFileSync(path, `${JSON.stringify({ ...readLast(path), ...ids })}\n`, { mode: 0o600 });
  } catch {
    // nothing to do: the next command simply finds no `@last`
  }
}

function resolveOne(word: string, last: LastIds): string {
  if (word === LAST_SESSION) {
    if (last.session === undefined) {
      throw new UsageError("@last: no session is stored yet (create or use one first, for example agha sessions new)");
    }
    return last.session;
  }
  if (word === LAST_TURN) {
    if (last.turn === undefined) {
      throw new UsageError("@last-turn: no turn is stored yet (run or follow a turn first)");
    }
    return last.turn;
  }
  return word;
}

/** The arguments and the string flags with `@last` and `@last-turn` replaced. */
export function resolveLast(args: readonly string[], flags: Flags, last: LastIds): { readonly args: string[]; readonly flags: Flags } {
  const values = new Map(Object.entries(flags.toObject()).map(([name, value]) => [name, typeof value === "string" ? resolveOne(value, last) : value] as const));
  return { args: args.map((word) => resolveOne(word, last)), flags: new Flags(values) };
}

const tokensOf = (command: Command): string[] => command.usage.split(/\s+/).filter((t) => t !== "");

/** The ids a command line used: its `<session-id>` and `<turn-id>` positionals (a command that deletes uses none). */
export function idsOfArgs(command: Command, args: readonly string[]): LastIds {
  if (command.path[command.path.length - 1] === "rm") {
    return {};
  }
  const tokens = tokensOf(command);
  const session = tokens[0] === "<session-id>" ? args[0] : undefined;
  const turn = tokens[1] === "<turn-id>" ? args[1] : undefined;
  return { ...(session === undefined ? {} : { session }), ...(turn === undefined ? {} : { turn }) };
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const idOf = (value: unknown): string | undefined => (typeof value === "object" && value !== null ? text((value as { id?: unknown }).id) : undefined);

/** The ids a result holds: `sessions new` gives `session.id`; others `sessionId`, `turnId`, `session.id` or `turn.id`. */
export function idsOfResult(command: Command, value: unknown): LastIds {
  const first = command.path[0];
  const makes = (first === "sessions" && command.path[1] === "new") || first === "run" || first === "chat" || first === "turns" || first === "follow";
  if (!makes || typeof value !== "object" || value === null) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const session = text(record["sessionId"]) ?? idOf(record["session"]) ?? (first === "sessions" ? text(record["id"]) : undefined);
  const turn = text(record["turnId"]) ?? idOf(record["turn"]);
  return { ...(session === undefined ? {} : { session }), ...(turn === undefined ? {} : { turn }) };
}
