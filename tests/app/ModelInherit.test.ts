import { describe, expect, test } from "bun:test";

import { buildPatch, credentialProblem, initialDraft, resetPatch, splitNulls } from "@agent-harness/app/features/models/Fields";
import type { Dict } from "@agent-harness/app/features/models/Fields";
import { LINK_FIELDS, inheritedView } from "@agent-harness/app/features/models/Inherit";


const card: Dict = { context_length: 200_000, top_provider: { max_completion_tokens: 8192 }, pricing: { prompt: "0.000003" } };
const provider: Dict = { model_defaults: { max_completion_tokens: 4096 } };
const link: Dict = { id: "p:x", context_length: 100_000, pricing: { prompt: "0.0000008" } };
const view = (id: string) => inheritedView(link, card, provider, { "output.max_tokens": "provider_default" }).find((one) => one.field.id === id)!;

describe("the inherited and the own value of a field", () => {
  test.each([
    ["context_length", "input.max_tokens"],
    ["max_completion_tokens", "output.max_tokens"],
    ["overrides.input.cache_points", "input.cache_points"],
    ["pricing.prompt", "pricing.prompt"],
  ])("%s reads canonical source %s from the host", (field, path) => {
    const provider = { model_defaults: { context_length: 100000, max_completion_tokens: 8192, overrides: { input: { cache_points: true } } } };
    const row = inheritedView({}, card, provider, { [path]: "user" }).find(one => one.field.id === field)!;
    expect(row.source).toBe("user");
  });

  test.each([
    ["an overridden field keeps the value it would inherit", "context_length", { own: "100000", overridden: true, inherited: "200000", source: "model" }],
    ["a provider default wins over the card", "max_completion_tokens", { own: "", overridden: false, inherited: "4096", source: "provider_default" }],
    ["a price is shown per million tokens", "pricing.prompt", { own: "0.8", overridden: true, inherited: "3", source: "model" }],
    ["a field nobody gives is empty", "discount", { own: "", overridden: false, inherited: "", source: null }],
  ])("%s", (_what, id, expected) => {
    const one = view(id);
    expect({ own: one.own, overridden: one.overridden, inherited: one.inherited, source: one.source }).toEqual(expected);
  });
});

describe("giving an override back", () => {
  const field = LINK_FIELDS.find((one) => one.id === "overrides.input.cache_ttl_1h")!;

  test("the reset patch is null at the field's path", () => {
    expect(resetPatch(field)).toEqual({ overrides: { input: { cache_ttl_1h: null } } });
  });

  test("an emptied box that had a value makes that patch; an untouched box makes none", () => {
    const current: Dict = { overrides: { input: { cache_ttl_1h: true } } };
    expect(buildPatch(LINK_FIELDS, current, { ...initialDraft(LINK_FIELDS, current), [field.id]: "" }).patch).toEqual(resetPatch(field));
    expect(buildPatch(LINK_FIELDS, current, initialDraft(LINK_FIELDS, current)).patch).toEqual({});
  });

  test("nulls go to unset and values to set", () => {
    expect(splitNulls({ pricing: { prompt: null, completion: "0.1" }, key: null })).toEqual({ set: { pricing: { completion: "0.1" } }, unset: { pricing: { prompt: null }, key: null } });
  });
});

describe("the check of a form", () => {
  test.each([
    ["context_length", "abc", "Window"],
    ["context_length", "0", "Window"],
    ["discount", "1.5", "Discount"],
    ["pricing.prompt", "-3", "Input price"],
  ])("%s = %j is refused", (id, text, label) => {
    expect(buildPatch(LINK_FIELDS, {}, { [id]: text }).errors[id]).toContain(label);
  });

  test("a typed price is stored per token", () => {
    expect(buildPatch(LINK_FIELDS, {}, { "pricing.prompt": "3" }).patch).toEqual({ pricing: { prompt: "0.000003" } });
  });

  test.each([
    ["secret:env:ANTHROPIC_KEY", false],
    ["sk-ant-1234567890", true],
    ["AKIAABCDEFGHIJKLMNOP", true],
    ["abcdefghijklmnopqrstuvwxyz0123", true],
    ["my key", true],
  ])("credential %s is refused: %p", (text, refused) => {
    expect(credentialProblem(text) !== null).toBe(refused);
  });
});

describe("the four generation defaults of the catalogue", () => {
  const cardDefaults: Dict = { default_parameters: { temperature: 0.4, top_p: 0.9 }, reasoning: { default_effort: "medium" } };
  test.each([
    ["overrides.defaults.temperature", "0.4"],
    ["overrides.defaults.top_p", "0.9"],
    ["overrides.defaults.reasoning", "medium"],
    ["overrides.defaults.max_output_tokens", ""],
  ])("a provider model shows %s inherited as %j", (id, inherited) => {
    expect(inheritedView({}, cardDefaults, {}, {}).find((one) => one.field.id === id)?.inherited).toBe(inherited);
  });

  test("a provider model writes its own default under overrides.defaults", () => {
    const specs = LINK_FIELDS.filter((one) => one.id.startsWith("overrides.defaults."));
    const draft = { "overrides.defaults.max_output_tokens": "2048", "overrides.defaults.temperature": "0.2" };
    expect(buildPatch(specs, undefined, draft).patch).toEqual({ overrides: { defaults: { max_output_tokens: 2048, temperature: 0.2 } } });
  });

  test("a randomness above 1 is refused", () => {
    const specs = LINK_FIELDS.filter((one) => one.id === "overrides.defaults.temperature");
    expect(Object.keys(buildPatch(specs, undefined, { "overrides.defaults.temperature": "1.5" }).errors)).toHaveLength(1);
  });
});
