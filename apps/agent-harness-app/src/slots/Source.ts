import { useQuery } from "@tanstack/react-query";

import { useClient } from "../client/ClientProvider";
import { keys } from "../client/Query";
import { bindArgs } from "./Narrow";
import type { Bindings, DataMethod, Source } from "./Narrow";

// A block's `source` (docs/specs/UI_SLOTS.md, "Data sources"): one read-only method of the contract's list, called through the app's own client
// with the person's own token. The params are bound text, nothing is evaluated. `on_change` reads again when the app's own query for that
// data is invalidated (a turn ended, a session was made) or the window gets focus; a number is an interval in seconds.

/** The query root each method's data lives under, so an invalidation of that root reads the source again. */
const ROOTS: Readonly<Record<DataMethod, readonly string[]>> = {
  "sessions.list": keys.sessions.all,
  "projects.list": keys.projects.all,
  "plugins.list": keys.commands.plugins,
  "skills.list": keys.commands.skills,
  "tools.list": ["commands", "tools"],
  "commands.list": ["commands", "list"],
  "files.tree": keys.files.all,
};

const camel = (name: string): string => name.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());

/** Call `method` ("sessions.list" is `client.sessions.list`) with the params the wire spells in snake_case (the client reads camelCase). */
async function call(client: unknown, method: DataMethod, params: Readonly<Record<string, string>>): Promise<unknown> {
  const [space, name] = method.split(".") as [string, string];
  const target = (client as Record<string, Record<string, unknown> | undefined>)[space]?.[name];
  if (typeof target !== "function") {
    throw new Error(`this client has no ${method}`);
  }
  const fields = Object.fromEntries(Object.entries(params).map(([key, value]) => [camel(key), value]));
  return (target as (params: unknown) => Promise<unknown>).call((client as Record<string, unknown>)[space], fields);
}

/** The rows of a result: `items`, `entries` or `roots` of an object, or the array itself. Anything else is no rows. */
export function rowsOf(data: unknown): readonly unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  if (typeof data === "object" && data !== null) {
    for (const name of ["items", "entries", "roots"]) {
      const rows = (data as Record<string, unknown>)[name];
      if (Array.isArray(rows)) {
        return rows;
      }
    }
  }
  return [];
}

export type SourceState = { readonly status: "loading" } | { readonly status: "error"; readonly message: string } | { readonly status: "ready"; readonly rows: readonly unknown[] };

/** The state of one source: loading, an error (its message, as text), or the rows. `source` null is a block with static content: always ready with no rows. */
export function useSource(source: Source | null, given: Bindings): SourceState {
  const client = useClient();
  const params = source === null ? {} : bindArgs(source.params, given);
  const query = useQuery({
    queryKey: [...(source === null ? [] : ROOTS[source.method]), "ui-source", source?.method ?? null, params],
    queryFn: () => call(client, source!.method, params),
    enabled: source !== null,
    retry: false,
    staleTime: source !== null && source.refresh !== "on_change" ? source.refresh * 1000 : 5_000,
    refetchOnWindowFocus: source?.refresh === "on_change",
    refetchInterval: source !== null && source.refresh !== "on_change" ? source.refresh * 1000 : false,
  });
  if (source === null) {
    return { status: "ready", rows: [] };
  }
  if (query.isError) {
    return { status: "error", message: query.error instanceof Error ? query.error.message : "The data could not be read." };
  }
  return query.isSuccess ? { status: "ready", rows: rowsOf(query.data) } : { status: "loading" };
}
