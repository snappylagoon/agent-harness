import { describe, expect, test } from "bun:test";

import {
  ALL_CHIP,
  FAVORITES_CHIP,
  carryEffort,
  resolvedModel,
  chipKey,
  chipGroups,
  displayOrder,
  effortLabel,
  entryOf,
  favoriteEntries,
  filterEntries,
  groupEntries,
  FILTER_KEY,
  loadChip,
  reasoningOf,
  saveChip,
  shortName,
  shortcutIndex,
  startChip,
  toggleFavorite,
  visibleGroups,
} from "@agent-harness/app/features/chat/Models";
import type { ModelEntry, OfferingLike } from "@agent-harness/app/features/chat/Models";

// The logic under the model selector, as tables: what an offering says about reasoning, how the models are grouped, found and starred, and
// which level a model gets.

const offering = (address: string, name: string | null, lab: string | null, reasoning: Record<string, unknown> | null = null): OfferingLike => ({
  address,
  name,
  providerId: address.split(":")[0]!,
  lab: lab === null ? null : { id: lab.toLowerCase(), name: lab },
  capabilities: { input: reasoning === null ? {} : { reasoning } },
});

const SONNET = offering("bedrock:sonnet", "Claude Sonnet 5.5", "Anthropic", { mandatory: true, supportedEfforts: ["max", "low", "high", "medium", "xhigh"], defaultEffort: "high" });
const HAIKU = offering("bedrock:haiku", "Claude Haiku 5.5", "Anthropic", { mandatory: false, defaultEnabled: false, supportedEfforts: ["off", "low", "high"] });
const OPUS = offering("bedrock:opus", "Claude Opus 5.5", "Anthropic", { mandatory: true, supportedEfforts: ["low", "medium"] });
const ATLAS = offering("northwind:atlas", "Atlas 5", "Northwind", { mandatory: false, defaultEnabled: true, supportedEfforts: ["off", "low"] });
const PLAIN = offering("demo:fast", "Demo Fast", null);
const ENTRIES = [SONNET, HAIKU, OPUS, ATLAS, PLAIN].map(entryOf);
const entry = (address: string): ModelEntry => ENTRIES.find((one) => one.address === address)!;

describe("reasoningOf", () => {
  test.each<[string, OfferingLike, string[], string | null]>([
    ["the local scale is ordered and the declared default is used", SONNET, ["low", "medium", "high", "xhigh"], "high"],
    ["a model that can switch it off defaults to off", HAIKU, ["off", "low", "medium", "high", "xhigh"], "off"],
    ["a mandatory model defaults to local medium", OPUS, ["low", "medium", "high", "xhigh"], "medium"],
    ["one that reasons by default does not default to off", ATLAS, ["off", "low", "medium", "high", "xhigh"], "medium"],
  ])("%s", (_label, one, efforts, defaultEffort) => {
    expect(reasoningOf(one.capabilities)).toEqual({ efforts, defaultEffort, kind: "levels" } as never);
  });

  test("a mandatory model is never offered off, even when the list holds it", () => {
    expect(reasoningOf({ input: { reasoning: { mandatory: true, supportedEfforts: ["off", "low", "high"] } } }).efforts).toEqual(["low", "medium", "high", "xhigh"]);
  });

  test.each<[string, Record<string, unknown>, string]>([
    ["an empty list says the model does not reason", { input: { reasoning: { mandatory: false, supportedEfforts: [] } } }, "none"],
    ["a missing capabilities part says nothing", {}, "unknown"],
    ["a missing list says nothing", { input: { reasoning: { mandatory: false } } }, "unknown"],
    ["a set that was not encoded ({}) says nothing", { input: { reasoning: { supportedEfforts: {} } } }, "unknown"],
    ["efforts this app does not know say nothing", { input: { reasoning: { supportedEfforts: ["warp"] } } }, "unknown"],
  ])("%s", (_label, capabilities, kind) => {
    expect(reasoningOf(capabilities)).toMatchObject({ efforts: [], defaultEffort: null, kind });
  });
});

describe("groupEntries", () => {
  test("Luna is served by OpenRouter and remains created by OpenAI", () => {
    const luna = entryOf(offering("openrouter:openai/gpt-6-luna", "GPT-6 Luna", "OpenAI"));
    expect([luna.groupId, luna.groupName, luna.creatorName]).toEqual(["provider:openrouter", "OpenRouter", "OpenAI"]);
    expect(filterEntries([luna], "OpenAI OpenRouter")).toEqual([luna]);
  });
  test("one group per serving provider, independently of creator, by name", () => {
    const groups = groupEntries(ENTRIES);
    expect(groups.map((group) => [group.name, group.entries.map((one) => one.name)])).toEqual([
      ["Amazon Bedrock", ["Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Opus 5.5"]],
      ["demo", ["Demo Fast"]],
      ["northwind", ["Atlas 5"]],
    ]);
  });
});

const GROUPS_OF_ENTRIES = chipGroups(ENTRIES);

describe("chips and groups", () => {
  const GROUPS = GROUPS_OF_ENTRIES;
  const shownNames = (chip: string, query = "", favorites: string[] = []): string[][] => visibleGroups(ENTRIES, GROUPS, chip, query, favorites).map((group) => [group.name, ...group.entries.map((one) => one.name)]);

  test("the chips are the makers, the fullest first, then by name", () => {
    expect(GROUPS.map((group) => group.name)).toEqual(["Amazon Bedrock", "demo", "northwind"]);
  });

  test.each<[string, string, string, string[], string[][]]>([
    ["All lists every group", ALL_CHIP, "", [], [["Amazon Bedrock", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Opus 5.5"], ["demo", "Demo Fast"], ["northwind", "Atlas 5"]]],
    ["a provider chip lists its group only", "provider:northwind", "", [], [["northwind", "Atlas 5"]]],
    ["the search narrows within the chip", "provider:bedrock", "haiku", [], [["Amazon Bedrock", "Claude Haiku 5.5"]]],
    ["the search leaves out a chip's other makers", "provider:northwind", "claude", [], []],
    ["the search narrows All and drops the empty groups", ALL_CHIP, "5", [], [["Amazon Bedrock", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Opus 5.5"], ["northwind", "Atlas 5"]]],
    ["Favorites is grouped too, in the order added within a group", FAVORITES_CHIP, "", ["northwind:atlas", "bedrock:opus", "bedrock:sonnet"], [["Amazon Bedrock", "Claude Opus 5.5", "Claude Sonnet 5.5"], ["northwind", "Atlas 5"]]],
    ["Favorites with none is empty", FAVORITES_CHIP, "", [], []],
  ])("%s", (_label, chip, query, favorites, expected) => {
    expect(shownNames(chip, query, favorites)).toEqual(expected);
  });

  test("Ctrl+n follows the rows as drawn, group after group", () => {
    const order = displayOrder(visibleGroups(ENTRIES, GROUPS, ALL_CHIP, "", []));
    expect([0, 1, 2, 3].map((index) => order[shortcutIndex(String(index + 1), order.length)!]!.name)).toEqual(["Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Opus 5.5", "Demo Fast"]);
  });
});

describe("startChip", () => {
  test.each<[string, string | null, string[], string]>([
    ["nothing stored and no favourites: All", null, [], ALL_CHIP],
    ["nothing stored with favourites: Favorites", null, ["a"], FAVORITES_CHIP],
    ["the last chip is kept", "provider:northwind", ["a"], "provider:northwind"],
    ["All is kept even with favourites", ALL_CHIP, ["a"], ALL_CHIP],
    ["Favorites without favourites falls back to All", FAVORITES_CHIP, [], ALL_CHIP],
    ["a maker that is gone falls back", "lab:gone", [], ALL_CHIP],
  ])("%s", (_label, stored, favorites, expected) => {
    expect(startChip(stored, GROUPS_OF_ENTRIES, favorites)).toBe(expected);
  });

  test("with no storage the last chip reads as none and saving does not throw", () => {
    // Another test file in the same run may have installed a DOM: remove its storage for this test, then put it back.
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "localStorage");
    try {
      expect(globalThis.localStorage).toBeUndefined();
      expect(() => saveChip("provider:northwind")).not.toThrow();
      expect(loadChip()).toBeNull();
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "localStorage", descriptor);
      }
    }
  });
});

describe("filterEntries", () => {
  test.each([
    ["", 5],
    ["haiku", 1],
    ["CLAUDE 5.5", 3],
    ["northwind:", 1],
    ["zzz", 0],
  ])("%j finds %d", (query, count) => {
    expect(filterEntries(ENTRIES, query)).toHaveLength(count);
  });
});

describe("favourites", () => {
  test("they list in the order added, and leave out a model no longer offered", () => {
    expect(favoriteEntries(ENTRIES, ["northwind:atlas", "gone:model", "bedrock:sonnet"]).map((one) => one.name)).toEqual(["Atlas 5", "Claude Sonnet 5.5"]);
  });

  test.each([
    [["a"], "b", ["a", "b"]],
    [["a", "b"], "a", ["b"]],
  ])("toggle %j with %s", (before, address, after) => {
    expect(toggleFavorite(before, address)).toEqual(after);
  });
});

describe("shortcutIndex", () => {
  test.each([
    ["1", 6, 0],
    ["4", 6, 3],
    ["5", 6, null],
    ["3", 2, null],
    ["a", 6, null],
    ["0", 6, null],
  ])("Ctrl+%s over %d rows", (key, rows, index) => {
    expect(shortcutIndex(key, rows)).toBe(index);
  });
});

describe("carryEffort", () => {
  test.each([
    ["it keeps the level a model honours", "bedrock:sonnet", "xhigh", "xhigh"],
    ["it carries a local level even when the native scale is smaller", "bedrock:haiku", "xhigh", "xhigh"],
    ["it normalizes the legacy maximum label", "bedrock:haiku", "max", "xhigh"],
    ["it normalizes the legacy minimal label", "bedrock:haiku", "minimal", "low"],
    ["it takes the default when there was no level", "bedrock:sonnet", "", "high"],
    ["a model with no levels has none", "demo:fast", "high", ""],
  ])("%s", (_label, address, current, expected) => {
    expect(carryEffort(entry(address), current)).toBe(expected);
  });

  test("no model: no level", () => {
    expect(carryEffort(undefined, "high")).toBe("");
  });
});

describe("names", () => {
  test.each([
    ["the word a maker's models share goes", "bedrock:sonnet", "Sonnet 5.5"],
    ["a lone model keeps its name", "northwind:atlas", "Atlas 5"],
    ["so does a small group", "demo:fast", "Demo Fast"],
  ])("%s", (_label, address, short) => {
    const one = entry(address);
    expect(shortName(one, groupEntries(ENTRIES).find((group) => group.id === one.groupId))).toBe(short);
  });

  test.each([
    ["xhigh", "xHigh"],
    ["off", "Off"],
    ["max", "xHigh"],
    ["turbo", "turbo"],
  ])("level %s reads %s", (effort, label) => {
    expect(effortLabel(effort)).toBe(label);
  });
});

describe("chipKey", () => {
  test.each<[string, string | undefined, string]>([
    ["the composer keeps today's key", undefined, FILTER_KEY],
    ["a storageKey gets its own", "models.field", `${FILTER_KEY}:models.field`],
  ])("%s", (_label, storageKey, expected) => {
    expect(chipKey(storageKey)).toBe(expected);
  });
});

describe("resolvedModel: the model the composer names", () => {
  const offered = [{ address: "a:first" }, { address: "b:second" }];
  test.each<[string, string, string | null, readonly { address: string }[], string]>([
    ["a chosen model wins", "b:second", "a:first", offered, "b:second"],
    ["none chosen: the session's own setting", "", "b:second", offered, "b:second"],
    ["none chosen, no setting: the first on offer", "", null, offered, "a:first"],
    ["an empty setting is no setting", "", "", offered, "a:first"],
    ["nothing on offer: nothing to name", "", null, [], ""],
  ])("%s", (_name, chosen, effective, list, expected) => {
    expect(resolvedModel(chosen, effective, list)).toBe(expected);
  });
});
