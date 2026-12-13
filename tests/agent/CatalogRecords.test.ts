import { describe, expect, test } from "bun:test";

import { aiMessageFromText, AiRole } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { AiUsageSchema } from "@agent-harness/core/generation/index";
import {
  AiCatalogSelectedSchema,
  AiCatalogShownSchema,
  AiSkillsSuggestedSchema,
  AiToolsLoadedSchema,
  catalogShownIn,
  loadedIn,
  skillsSuggestedIn,
} from "@agent-harness/agent/records/Catalog";
import { AiSummarizedSchema, operationUsages, stepMessage, usageByCaller } from "@agent-harness/agent/records/Messages";
import { SkillsTaken } from "@agent-harness/agent/SkillResources";

// The lazy catalog's records, read from a transcript (docs/specs/LAZY_CATALOG_PLAN.md): what is loaded, what still counts as shown.

const user = (id: string): AiMessage => aiMessageFromText(AiRole.USER, `ask ${id}`, { id });
const calls = (...names: string[]): AiMessage => ({
  id: null,
  role: AiRole.ASSISTANT,
  content: names.map((name, index) => ({ kind: "tool_use" as const, toolUseId: `tu-${name}-${index}`, name, input: {} })),
  caller: null,
});
const usage0 = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });
const summary = (...covers: string[]): AiMessage =>
  stepMessage([AiSummarizedSchema.parse({ node: "summarize", summaryMessageId: "s", covers, address: "a", usage: usage0 })]);
const shown = stepMessage([AiCatalogShownSchema.parse({ digest: "d", text: "Tools you can load" })]);
const suggested = stepMessage([AiSkillsSuggestedSchema.parse({ picks: ["pdf"], text: "Skills that may fit" })]);

describe("the loaded set", () => {
  test.each<[string, AiMessage[], string[]]>([
    ["a record", [user("m1"), stepMessage([AiToolsLoadedSchema.parse({ tools: ["docs___read"], by: "catalog_select" })])], ["docs___read"]],
    ["a tool the history calls, even when the record of its loading was cut", [user("m2"), calls("docs___read")], ["docs___read"]],
    ["nothing", [user("m3")], []],
  ])("%s", (_name, messages, expected) => {
    expect([...loadedIn(messages)].sort()).toEqual(expected);
  });
});

describe("a stored message whose anchor is hidden counts as absent, so it is stored again", () => {
  test.each<[string, AiMessage[], boolean]>([
    ["anchor still sent", [user("m1"), shown], true],
    ["anchor covered by a summary", [user("m1"), shown, summary("m1")], false],
    ["a later turn's anchor is sent", [user("m1"), shown, user("m2"), summary("m1")], false],
  ])("catalog: %s", (_name, messages, present) => {
    expect(catalogShownIn(messages) !== null).toBe(present);
  });

  test.each<[string, AiMessage[], boolean]>([
    ["anchor still sent", [user("m1"), suggested], true],
    ["anchor covered by a summary", [user("m1"), suggested, summary("m1")], false],
  ])("skills note: %s", (_name, messages, present) => {
    expect(skillsSuggestedIn(messages) !== null).toBe(present);
  });
});

describe("the check's side call is counted", () => {
  test("operationUsages and usageByCaller see the catalog_selected record", () => {
    const usage = AiUsageSchema.parse({ inputTokens: 7, outputTokens: 3 });
    const record = stepMessage([AiCatalogSelectedSchema.parse({ node: "catalog_check", skills: [], tools: [], address: "a", usage })]);
    expect(operationUsages([record])).toHaveLength(1);
    expect(usageByCaller([record]).get(null)?.inputTokens).toBe(7);
  });
});

describe("skills taken are per conversation and bounded", () => {
  test("one conversation's skill is not another's; binding replaces", () => {
    const taken = new SkillsTaken();
    taken.add("a", "pdf");
    expect([taken.has("a", "pdf"), taken.has("b", "pdf")]).toEqual([true, false]);
    taken.bind("a", []);
    expect(taken.has("a", "pdf")).toBe(false);
  });

  test("the least recently bound conversation is released", () => {
    const taken = new SkillsTaken();
    for (let index = 0; index < 70; index += 1) {
      taken.bind(`c${index}`, ["pdf"]);
    }
    expect([taken.has("c0", "pdf"), taken.has("c69", "pdf")]).toEqual([false, true]);
  });
});
