import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiCauseCode } from "@agent-harness/agent/records/Cause";
import { KINDS } from "@agent-harness/core/ai/Kinds";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { OPERATIONS, OPERATION_PROMPT_IDS } from "@agent-harness/core/operations/Names";
import { SearchMode } from "@agent-harness/core/SearchMode";
import { WireErrorCode } from "@agent-harness/protocol";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { ratchetProblems } from "./Ratchet";
import { matchesOutside } from "./SourceScan";

// Wire strings are spelled once, in a constants module; everything else imports them, so a rename is one edit and a typo is
// a type error. Each rule scans the production sources for a literal of its vocabulary outside the rule's homes. The
// literals that existed when the guard landed are recorded in `ratchet-exceptions.json` and may only shrink.

const alternation = (words: readonly string[]): string => words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const values = (...tables: readonly object[]): string[] => tables.flatMap((table) => Object.values(table) as string[]);

// An operation id (`memory.recall`) or a prompt id (`op_memory_recall`) is the table's alone, and so is a purpose in the usage ledger (it is the id). A call names an operation by indexing the table (`OPERATIONS["memory.recall"]`), a typed key.
const operationWords = [...Object.keys(OPERATIONS), ...OPERATION_PROMPT_IDS];

// A kind id is a common word (`chat`, `image`, `rerank`), so it is banned only where it names an endpoint; a kind path is banned as a quoted literal when it has a slash (`chat/completions`) or sits under the route prefix (`/api/v1/ai/rerank`).
const kindIds = alternation(KINDS.map((row) => row.id));
const kindPaths = KINDS.flatMap((row) => row.paths);
const kindSlashPaths = alternation(kindPaths.filter((path) => path.includes("/")));
const kindAllPaths = alternation(kindPaths);

const codes = alternation(values(AiErrorCode, AiCauseCode));
const modes = alternation(values(SearchMode));
const wireCodes = alternation(values(WireErrorCode));

const RULES: readonly (readonly [rule: string, pattern: RegExp, homes: readonly string[]])[] = [
  [
    "errorCode",
    new RegExp(`\\bcode\\s*(?::|[!=]==)\\s*"(?:${codes})"|\\b(?:requestError|transportError|throttleError|refused|failure|toolFailure)\\(\\s*"(?:${codes})"`, "g"),
    ["core/src/ErrorCodes.ts", "agent/src/records/Cause.ts"],
  ],
  // `new ApiError("...")` takes a `WireErrorCode` member; a code a client branches on or a server names is imported, not spelled.
  [
    "wireErrorCode",
    new RegExp(`\\bnew ApiError\\(\\s*"|\\b(?:code|reason)\\s*(?::|[!=]==)\\s*"(?:${wireCodes})"|\\b(?:fail|refuse)\\(\\s*"(?:${wireCodes})"`, "g"),
    ["protocol/src/wire/Errors.ts"],
  ],
  [
    "eventKind",
    new RegExp(`["'\`](?:${alternation(values(AiAgentEventKind, SessionEventKind))})["'\`]`, "g"),
    // `protocol/src/ws/Feed.ts` mirrors the kinds for the browser-safe contract, which may import neither package; Registry.test.ts keeps it equal.
    // `app/src/feed/Kinds.ts` is the desktop UI's own subset of them (the UI imports neither package); tests/app/Feed.test.ts checks each against `FEED_KINDS`.
    // `core/src/operations/Run.ts` defines the three operation event kinds that `agent/src/events/Kinds.ts` lists in the feed (core cannot import the agent).
    ["agent/src/events/Kinds.ts", "core/src/operations/Run.ts", "sessions/src/Events.ts", "protocol/src/ws/Feed.ts", "app/src/feed/Kinds.ts"],
  ],
  // `protocol/src/wire/Views.ts` spells the history hit kinds (`turn_summary`) of the wire view: the contract imports no other package.
  // `app/src/lib/Wire.ts` is the desktop UI's own table of the search modes, history sources and hit kinds (it imports neither package); tests/app/ScreensLogic.test.ts checks it against the protocol.
  ["operationName", new RegExp(`(?<!OPERATIONS\\[)["'\`](?:${alternation(operationWords)})["'\`]`, "g"), ["core/src/operations/Names.ts", "protocol/src/wire/Views.ts"]],
  // The `src/v1/Paths.ts` file of the api app builds the routes from the table.
  [
    "kindName",
    new RegExp(
      `["'\`]/?(?:${kindSlashPaths})["'\`]|["'\`]/api/v1/ai/(?:${kindAllPaths})|\\bendpoint\\s*(?::|[!=]==)\\s*"(?:${kindIds})"|\\bendpoints?\\[\\s*"(?:${kindIds})"\\s*\\]`,
      "g",
    ),
    ["core/src/ai/Kinds.ts", "api/src/v1/Paths.ts", "client-sdk/src/AiPaths.ts"],
  ],
  ["mcpName", /mcp__/g, ["core/src/McpNames.ts"]],
  ["searchMode", new RegExp(`(?:[!=]==|\\bcase)\\s*"(?:${modes})"|\\.includes\\("(?:${modes})"\\)`, "g"), ["core/src/SearchMode.ts"]],
];

describe("wire strings are spelled in their home", () => {
  test.each(RULES)(
    "%s",
    (rule, pattern, homes) => {
      expect(ratchetProblems(rule, matchesOutside(pattern, homes))).toEqual([]);
    },
    30_000,
  );
});
