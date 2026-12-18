import { CONFIG_DOCUMENT_KINDS as DOCUMENT_KINDS } from "@agent-harness/protocol";
type DocumentKind = (typeof DOCUMENT_KINDS)[number];

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderTable } from "../Format";
import { PAGE_FLAGS, paged } from "../Page";
import { confirm } from "./Mcp";

type VersionDiff = Awaited<ReturnType<Context["client"]["versions"]["diff"]>>;
type VersionSummary = Awaited<ReturnType<Context["client"]["versions"]["list"]>>["items"][number];

export const YES_FLAG = flag("yes", "boolean", "Do not ask", { short: "y" });
export const NOTE_FLAG = flag("note", "string", "Free text kept with the new version (500 characters at most)", { value: "<text>" });
export const EXPECTED_VERSION_FLAG = flag("expected-version", "number", "The latest version you saw; another latest is refused (version_conflict)", { value: "<n>" });

/** A version in a command line: a whole number from 1, `latest`, or (when `builtin` is allowed) `builtin`. */
export function versionRef(word: string, allowBuiltin = false): string {
  if (word === "latest" || (allowBuiltin && word === "builtin") || (/^\d+$/.test(word) && Number(word) >= 1)) {
    return word;
  }
  throw new UsageError(`a version is a number from 1, latest${allowBuiltin ? " or builtin" : ""} (got "${word}")`);
}

/** The history table: one row per version, newest first. */
export function renderVersions(items: readonly VersionSummary[]): string {
  return orNone(
    renderTable(
      ["version", "created", "author", "source", "note", "flags"],
      items.map((v) => [
        v.version,
        v.createdAt,
        v.author,
        v.source,
        v.note,
        [v.redacted ? "redacted" : null, v.purged ? "purged" : null, v.restoredFrom === null ? null : `restored-from v${v.restoredFrom}`].filter((f) => f !== null).join(", ") || null,
      ]),
    ),
    items.length,
    "versions",
  );
}

/** A diff for a person: the line hunks of each text value, then one line per structural change. */
export function renderDiff(diff: VersionDiff): string {
  const lines = [`v${diff.from} -> v${diff.to}${diff.identical ? " (identical)" : ""}`];
  for (const t of diff.text) {
    lines.push("", `--- ${t.path}`);
    for (const h of t.hunks) {
      lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines);
    }
  }
  if (diff.changes.length > 0) {
    lines.push("", "changes:", ...diff.changes.map((c) => `  ${c.op} ${c.path}`));
  }
  return lines.join("\n");
}

/** `history`, `versions` (the same), `diff` and `restore` of one group of documents of `kind`; `keyLabel` names the key in usage. */
export function versionCommands(group: readonly string[], kind: DocumentKind, keyLabel: string, options: { readonly allowBuiltin?: boolean; readonly alias?: string } = {}): Command[] {
  const history = (name: string): Command => ({
    path: [...group, name],
    summary: `The versions of one ${keyLabel}, newest first (who, when, where from, note)`,
    usage: `<${keyLabel}>`,
    min: 1,
    max: 1,
    client: true,
    flags: [...PAGE_FLAGS],
    examples: [`agha ${group.join(" ")} ${name} <${keyLabel}>`],
    async run(ctx) {
      const page = await paged(ctx, (extra) => ctx.client.versions.list({ kind, key: ctx.args[0]!, ...extra }));
      ctx.print(page, () => renderVersions(page.items));
    },
  });
  const diff: Command = {
    path: [...group, "diff"],
    summary: `What changed between two versions of a ${keyLabel}: text hunks and a list of changes (to defaults to latest, from to the one before)`,
    usage: `<${keyLabel}> [<from> [<to>]]`,
    min: 1,
    max: 3,
    client: true,
    flags: [],
    examples: [`agha ${group.join(" ")} diff <${keyLabel}>`, `agha ${group.join(" ")} diff <${keyLabel}> 2 latest`],
    async run(ctx) {
      const [key, from, to] = ctx.args as [string, string?, string?];
      const result = await ctx.client.versions.diff({
        kind,
        key,
        ...(from === undefined ? {} : { from: versionRef(from, options.allowBuiltin === true) }),
        ...(to === undefined ? {} : { to: versionRef(to, options.allowBuiltin === true) }),
      });
      ctx.print(result, () => renderDiff(result));
    },
  };
  const restore: Command = {
    path: [...group, "restore"],
    summary: `Write an old version of a ${keyLabel} back as a new version (the document's own checks run again)`,
    usage: `<${keyLabel}> <version>`,
    min: 2,
    max: 2,
    client: true,
    flags: [YES_FLAG, NOTE_FLAG, EXPECTED_VERSION_FLAG],
    examples: [`agha ${group.join(" ")} restore <${keyLabel}> 2 --yes --note "back to the good one"`],
    async run(ctx) {
      const [key, ref] = ctx.args as [string, string];
      const version = versionRef(ref);
      await confirm(ctx, `restore ${key} to ${version === "latest" ? "the latest version" : `v${version}`}?`, "not restored");
      const note = ctx.flags.string("note");
      const expected = ctx.flags.number("expected-version");
      const result = await ctx.client.versions.restore({
        kind,
        key,
        version,
        ...(expected === undefined ? {} : { expectedVersion: expected }),
        ...(note === undefined ? {} : { note }),
      });
      ctx.print(result, () => (result.changed ? `restored v${result.restoredFrom} as v${result.version.version}` : `no change: v${result.version.version} already has that content`));
    },
  };
  return [history("history"), ...(options.alias === undefined ? [] : [history(options.alias)]), diff, restore];
}

/** The history, diff and restore of MCP servers: kept here (not in Mcp.ts, which Versions imports `confirm` from) so the modules do not import each other. */
export const MCP_VERSION_COMMANDS: readonly Command[] = versionCommands(["mcp"], DOCUMENT_KINDS[3], "server-id");
