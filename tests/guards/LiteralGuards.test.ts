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


const alternation = (words: readonly string[]): string => words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const values = (...tables: readonly object[]): string[] => tables.flatMap((table) => Object.values(table) as string[]);

const operationWords = [...Object.keys(OPERATIONS), ...OPERATION_PROMPT_IDS];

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
  [
    "wireErrorCode",
    new RegExp(`\\bnew ApiError\\(\\s*"|\\b(?:code|reason)\\s*(?::|[!=]==)\\s*"(?:${wireCodes})"|\\b(?:fail|refuse)\\(\\s*"(?:${wireCodes})"`, "g"),
    ["protocol/src/wire/Errors.ts"],
  ],
  [
    "eventKind",
    new RegExp(`["'\`](?:${alternation(values(AiAgentEventKind, SessionEventKind))})["'\`]`, "g"),
    ["agent/src/events/Kinds.ts", "core/src/operations/Run.ts", "sessions/src/Events.ts", "protocol/src/ws/Feed.ts", "app/src/feed/Kinds.ts"],
  ],
  ["operationName", new RegExp(`(?<!OPERATIONS\\[)["'\`](?:${alternation(operationWords)})["'\`]`, "g"), ["core/src/operations/Names.ts", "protocol/src/wire/Views.ts"]],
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
