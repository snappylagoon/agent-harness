import { z } from "zod";
import { CONFIG_DOCUMENT_KINDS } from "../Versions";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam, page } from "../wire/Pagination";
import { VersionDiff, VersionDocument, VersionKeySummary, VersionSummary } from "../wire/Views";

// Version history of the file-backed documents (docs/specs/VERSION_HISTORY_AND_PICKERS_PLAN.md, 2.3). Every method is a
// tenant admin's: the stored content carries instructions, skill bodies and MCP specs.

const str = z.string();

const kind = z.enum(CONFIG_DOCUMENT_KINDS);
const key = str.min(1).meta({ description: "The document's key, as `versions.keys` gives it" });
const versionNumber = z.number().int().min(1);
/** A version in a path: a number or `latest`. The host reads the text. */
const versionRef = str.min(1).meta({ description: "A version number, or `latest` (the host reads the text)" });
/** A version to compare: a number, `latest`, or (a prompt only) `builtin`, the shipped text. */
const compareRef = str.min(1).meta({ description: "A version number, `latest` or, for a prompt, `builtin`" });

/** The version to purge: a number (never `latest`, which is refused anyway). */
const purgeRef = str.min(1).meta({ description: "A version number" });

const errors = ["version_not_found", "version_kind_unsupported", "versions_not_configured"] as const;

export const versions = methodsOf([
  defineMethod({
    method: "versions.keys",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/versions/{kind}`, status: 200 },
    summary: "The documents of a kind that have a history, deleted ones included, with their latest version",
    params: z.strictObject({
      kind,
      prefix: str.optional().meta({ description: "Only keys that start with this text" }),
      cursor: cursorParam,
      limit: limitParam(1, 200),
    }),
    result: page(VersionKeySummary),
    errors: ["version_kind_unsupported", "versions_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "versions.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/versions/{kind}/{key}`, status: 200 },
    summary: "The versions of one document, newest first, without their content",
    params: z.strictObject({ kind, key, cursor: cursorParam, limit: limitParam(1, 200) }),
    result: page(VersionSummary),
    errors: ["version_kind_unsupported", "versions_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "versions.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/versions/{kind}/{key}/{version}`, status: 200 },
    summary: "One version of a document with its stored content (`latest` is the newest)",
    params: z.strictObject({ kind, key, version: versionRef }),
    result: VersionDocument,
    errors: [...errors],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "versions.diff",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/versions/{kind}/{key}/diff`, status: 200 },
    summary: "What changed between two versions of a document: structured changes plus the line hunks of text values. Either direction",
    params: z.strictObject({
      kind,
      key,
      from: compareRef.optional().meta({ description: "The version compared from; `to` minus one when absent" }),
      to: compareRef.optional().meta({ description: "The version compared to; `latest` when absent" }),
    }),
    result: VersionDiff,
    errors: [...errors],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "versions.restore",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/versions/{kind}/{key}/{version}/restore`, status: 200 },
    summary: "Write an old version back through the document's own write path (its checks run again). The result is a new version; restoring the latest changes nothing",
    params: z.strictObject({
      kind,
      key,
      version: versionRef,
      expected_version: versionNumber.optional().meta({ description: "The latest version the caller saw; another latest is `version_conflict`" }),
      note: str.max(500).optional().meta({ description: "Free text kept with the new version" }),
    }),
    result: z.object({
      restored_from: versionNumber,
      version: VersionSummary.meta({ description: "The new version (the latest when nothing changed)" }),
      changed: z.boolean().meta({ description: "False when the content equals the latest: nothing was written" }),
    }),
    errors: [
      ...errors,
      "version_conflict",
      "agent_read_only",
      "agent_invalid",
      "agent_exists",
      "prompt_invalid",
      "mcp_server_refused",
      "mcp_server_invalid",
      "mcp_not_configured",
      "agents_not_configured",
      "prompts_not_configured",
    ],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "versions.purge",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/versions/{kind}/{key}/{version}`, status: 200 },
    summary: "Hard-delete the content of one version (for a secret saved by mistake). The row stays with `purged: true`; the latest version is refused",
    params: z.strictObject({ kind, key, version: purgeRef }),
    result: z.object({ purged: z.boolean() }),
    errors: [...errors, "invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
