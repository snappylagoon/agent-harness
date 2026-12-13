import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../guards/SourceScan";

// A reader of docs/specs/PROTOCOL_CATALOGUE.md: the tables of section 4 (routing and contract), the error tables of 1.7 and the
// feed tables of 4.14. The document is the reference; the registry is checked against what this returns.

export const CATALOGUE_PATH = "docs/specs/PROTOCOL_CATALOGUE.md";

const lines = (): string[] => readFileSync(join(ROOT, CATALOGUE_PATH), "utf8").replaceAll("\r\n", "\n").split("\n");

/** The cells of a markdown table row, split on `|` outside backticks. */
export function cellsOf(row: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (const char of row.trim().replace(/^\|/, "").replace(/\|$/, "")) {
    if (char === "`") {
      inCode = !inCode;
    }
    if (char === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

/** Every table of the document: its header cells and its rows. */
export type Table = { readonly header: string[]; readonly rows: string[][]; readonly line: number };

export function tables(): Table[] {
  const all = lines();
  const out: Table[] = [];
  for (let index = 0; index < all.length; index += 1) {
    const line = all[index]!;
    if (line.startsWith("|") && all[index + 1]?.startsWith("|---")) {
      const rows: string[][] = [];
      let cursor = index + 2;
      while (all[cursor]?.startsWith("|")) {
        rows.push(cellsOf(all[cursor]!));
        cursor += 1;
      }
      out.push({ header: cellsOf(line), rows, line: index + 1 });
      index = cursor - 1;
    }
  }
  return out;
}

export const backticked = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

export type Routing = {
  readonly method: string;
  readonly transport: string;
  /** Every `VERB /route` the REST cell names (the query string removed). */
  readonly routes: readonly { verb: string; route: string }[];
  /** The first token of the REST cell when it is only a verb (`PUT` the same routes). */
  readonly verbOnly: string | null;
  readonly host: string;
  readonly status: string;
};

const METHOD_NAME = /^[a-z_]+(\.[a-z_]+)+$/;

/** The routing tables: `| Method | Transport | REST | Host | Status | Access |`. */
export function routingRows(): Routing[] {
  const subscriptions: Routing[] = tables()
    .filter((table) => table.header[0] === "Method" && table.header[2]?.startsWith("Event payload"))
    .flatMap((table) => table.rows)
    .map((cells) => ({ method: backticked(cells[0]!)[0]!, transport: "ws", routes: [], verbOnly: null, host: cells[5]!, status: cells[6]! }));
  const rows = routingRowsOfSection4();
  const names = new Set(rows.map((row) => row.method));
  return [...rows, ...subscriptions.filter((row) => !names.has(row.method))];
}

function routingRowsOfSection4(): Routing[] {
  return tables()
    .filter((table) => table.header[0] === "Method" && table.header[1] === "Transport")
    .flatMap((table) => table.rows)
    .map((cells) => {
      const method = backticked(cells[0]!)[0]!;
      const rest = cells[2]!;
      const routes = backticked(rest)
        .map((token) => /^(GET|POST|PUT|PATCH|DELETE) (\/[^\s?]*)/.exec(token))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => ({ verb: match[1]!, route: match[2]! }));
      const first = backticked(rest)[0] ?? "";
      return {
        method,
        transport: cells[1]!,
        routes,
        verbOnly: /^(GET|POST|PUT|PATCH|DELETE)$/.test(first) ? first : null,
        host: cells[3]!,
        status: cells[4]!,
      };
    })
    .filter((row) => METHOD_NAME.test(row.method));
}

export type Contract = { readonly method: string; readonly params: string; readonly errors: string[] };

/** The contract tables: `| Method | Params | Result | Errors | Notes |`. */
export function contractRows(): Contract[] {
  // `turns.follow` is in two tables (4.3 with its errors, 4.14 with its event): the first one counts.
  const seen = new Set<string>();
  return contractRowsOfAllTables().filter((row) => !seen.has(row.method) && seen.add(row.method));
}

function contractRowsOfAllTables(): Contract[] {
  return tables()
    .filter((table) => table.header[0] === "Method" && table.header[1] === "Params")
    .flatMap((table) =>
      table.rows.map((cells) => ({ method: backticked(cells[0]!)[0]!, params: cells[1]!, errors: table.header[3] === "Errors" ? backticked(cells[3]!).filter((token) => /^[a-z_]+(.[a-z_]+)*$/.test(token) && !token.startsWith("details.")) : [] })),
    )
    .filter((row) => METHOD_NAME.test(row.method));
}

/** The pieces of a cell at the top level (outside parentheses, brackets, braces and backticks), split on `;` and `,`. */
function topLevelPieces(cell: string, separators = ";,"): string[] {
  const pieces: string[] = [];
  let depth = 0;
  let inCode = false;
  let current = "";
  for (const char of cell) {
    if (char === "`") {
      inCode = !inCode;
    } else if (!inCode && "([{".includes(char)) {
      depth += 1;
    } else if (!inCode && ")]}".includes(char)) {
      depth -= 1;
    }
    if (!inCode && depth === 0 && separators.includes(char)) {
      pieces.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  pieces.push(current.trim());
  return pieces;
}

/** The param names a Params cell declares: a piece that starts with a snake_case token in backticks. */
export function declaredParams(cell: string): string[] {
  // A cell separates its params with `;` (a description may hold commas), or with commas when it has no top-level `;`.
  const separator = topLevelPieces(cell, ";").length > 1 ? ";" : ",";
  return topLevelPieces(cell, separator)
    .map((piece) => /^`([a-z][a-z0-9_]*)`/.exec(piece)?.[1])
    .filter((name): name is string => name !== undefined);
}

/** Every backticked token of a Params cell that is a snake_case word: the loose reading, for "is this field in the document?". */
export function mentionedParams(cell: string): Set<string> {
  return new Set(backticked(cell).filter((token) => /^[a-z][a-z0-9_]*$/.test(token)));
}

export type ErrorRow = { readonly status: number | null; readonly codes: string[]; readonly line: number };

/** The error tables of 1.7: A (`| Status | Class | Codes |`) and B (`| Status | Code | When |`), as status and codes. */
export function errorRows(): ErrorRow[] {
  return tables()
    .filter((table) => table.header[0] === "Status" && (table.header[1] === "Class" || table.header[1] === "Code"))
    .flatMap((table) =>
      table.rows.map((cells) => ({
        status: /^\d+$/.test(cells[0]!) ? Number(cells[0]) : null,
        codes: table.header[1] === "Class" ? backticked(cells[2]!) : backticked(cells[1]!),
        line: table.line,
      })),
    );
}

/** The `AiErrorCode` list of section 1.7 C. */
export function documentedAiErrorCodes(): string[] {
  const text = lines().find((line) => line.startsWith("- `error_code` / `AiErrorCode`"))!;
  return backticked(text.slice(text.indexOf("`approval_denied`"))).filter((token) => /^[a-z_]+$/.test(token));
}

export type FeedRow = { readonly kind: string; readonly cls: string; readonly fields: string[] };

/** Event kinds with their class and payload fields from the feed tables (loop groups, session events, markers). */
export function feedRows(): { loop: FeedRow[]; session: FeedRow[]; markers: FeedRow[] } {
  const all = tables();
  const loop = all
    .filter((table) => table.header[0] === "Group")
    .flatMap((table) => table.rows)
    .flatMap((cells) => loopCell(cells[1]!));
  const sessionTable = all.find((table) => table.rows[0]?.[0] === "`session.created`");
  const session = (sessionTable?.rows ?? []).map((cells) => ({
    kind: backticked(cells[0]!)[0]!,
    cls: "session",
    fields: backticked(cells[1]!.replace(/\([^)]*\)/g, "")).filter((token) => /^[a-zA-Z]+$/.test(token)),
  }));
  const markerTable = all.find((table) => table.rows[0]?.[0] === "`feed.gap`");
  const markers = (markerTable?.rows ?? []).map((cells) => ({
    kind: backticked(cells[0]!)[0]!,
    cls: "marker",
    fields: backticked(cells[1]!.replace(/\([^)]*\)/g, "")).filter((token) => /^[a-zA-Z]+$/.test(token)),
  }));
  return { loop, session, markers };
}

/** One row per kind of a feed cell; kinds that share one payload ("a (observe) and b (observe): ...") get the same fields. */
function loopCell(cell: string): FeedRow[] {
  const marker = /`([a-z_.]+)` \((commit|observe)[,)]/g;
  const found = [...cell.matchAll(marker)];
  const rows: FeedRow[] = [];
  let pending: { kind: string; cls: string }[] = [];
  found.forEach((match, index) => {
    pending.push({ kind: match[1]!, cls: match[2]! });
    const end = found[index + 1]?.index ?? cell.length;
    const segment = cell.slice(match.index! + match[0].length, end);
    const colon = segment.indexOf(":");
    if (colon >= 0) {
      const payload = segment.slice(colon + 1).replace(/\([^)]*\)/g, "");
      const fields = backticked(payload).filter((token) => /^[a-zA-Z]+$/.test(token));
      for (const entry of pending) {
        rows.push({ ...entry, fields });
      }
      pending = [];
    }
  });
  return rows;
}
