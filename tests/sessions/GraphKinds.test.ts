import { describe, expect, test } from "bun:test";

import { graphAspectsSet, graphKind, sessionGraphKindProblems } from "@agent-harness/sessions/graphs";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";

// What a session graph kind reads of `operations` (the aspects a graph decides on), as one table; the kinds and what they allow
// are in `sessions/graphs`.

const config = (operations: object) => SessionConfigSchema.parse({ operations });

describe("the operations a session graph kind refuses", () => {
  test.each([
    ["chat reads title, memory, summaries and catalogue", "chat", { title: { enabled: true }, memory: { enabled: true }, summaries: { enabled: true }, catalogue: { enabled: false } }, []],
    ["every kind leaves decisions and permission to the agent", "evaluation", { decisions: { enabled: false }, permission: { enabled: false } }, []],
    ["evaluation reads no title", "evaluation", { title: { enabled: true } }, ["title is not a setting of the evaluation session graph"]],
    ["evaluation reads no turn summary", "evaluation", { summaries: { operations: { turn: { enabled: true } } } }, ["summaries.turn is not a setting of the evaluation session graph"]],
    ["evaluation supports the window strategy only", "evaluation", { summaries: { options: { strategy: "summarize" } } }, ["the evaluation session graph does not support the summarize history strategy"]],
    ["operation reads no history strategy", "operation", { summaries: { options: { strategy: "window" } } }, ["the operation session graph does not support the window history strategy"]],
    ["operation reads no title", "operation", { title: { enabled: true } }, ["title is not a setting of the operation session graph"]],
  ] as const)("%s", (_name, kind, operations, problems) => {
    expect(sessionGraphKindProblems(graphKind(kind)!, config(operations))).toEqual([...problems]);
  });

  test("a type with no session graph may not set the aspects a graph decides on", () => {
    expect(graphAspectsSet(config({ title: { enabled: true }, decisions: { enabled: true }, summaries: {} }))).toEqual(["title"]);
  });
});
