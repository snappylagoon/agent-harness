import { describe, expect, test } from "bun:test";
import { createLocalization, negotiateLocale, localeMetadata, createFormatters, transitionLocale, type LocaleEvent, type LocaleState } from "../src";
import { compileMessageOrThrow } from "@lingui/message-utils/compileMessage";
import { completeness, generatedFiles, pseudoText, validateDescriptors, validateTranslation } from "../scripts/Catalogs";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";

describe("locale policy", () => {
  test.each([
    ["en-GB", {}, "en"], ["en-US-u-nu-latn", {}, "en"], ["pt-PT", {}, "en"], ["bad_locale", {}, "en"],
    ["en-XA", { development: true }, "en"], ["en-XA", { development: false, explicit: true }, "en"],
    ["en-XA", { development: true, explicit: true }, "en-XA"],
  ] as const)("%s %j -> %s", (locale, options, expected) => expect(negotiateLocale([locale], options)).toBe(expected));
  test("RTL metadata follows script without shipping an RTL catalog", () => {
    expect(localeMetadata("ar").direction).toBe("rtl");
    expect(localeMetadata("ar-Latn").direction).toBe("ltr");
    expect(localeMetadata("en-XA").direction).toBe("ltr");
  });
  test("formatting region, timezone and currency remain explicit", () => {
    const format = createFormatters({ regionLocale: "en-GB", timeZone: "UTC", currency: "EUR" });
    expect(format.number(1234.5)).toBe("1,234.5");
    expect(format.date(new Date("2026-01-02T00:00:00Z"))).toBe("02/01/2026");
    expect(format.currency(12)).toBe("€12.00");
    expect(() => createFormatters({ regionLocale: "en" }).currency(1)).toThrow("Currency");
  });
});

test.each([
  { type: "requested", locale: "en", requestId: 1 },
  { type: "loaded", requestId: 1 },
  { type: "cancelled", requestId: 1 },
  { type: "failed", requestId: 1, error: "late" },
] satisfies LocaleEvent[])("reducer ignores stale $type event", (event) => {
  const state: LocaleState = { status: "loading", locale: "en", requestedLocale: "en-XA", requestId: 2 };
  expect(transitionLocale(state, event)).toBe(state);
});

test("bundled offline English and ICU values work without loader", () => {
  const engine = createLocalization({ loadCatalog: async () => { throw new Error("offline"); } });
  expect(engine.t("common.greeting.hello", { name: "Alex" })).toBe("Hello, Alex");
  expect(engine.t("common.items.count", { count: 1 })).toBe("1 item");
  expect(engine.t("common.items.count", { count: 3 })).toBe("3 items");
  expect(() => engine.t("missing" as never, {} as never)).toThrow("Unknown message");
});

test("late catalog cannot replace a newer activation", async () => {
  let resolve!: (value: {}) => void;
  const engine = createLocalization({ development: true, loadCatalog: () => new Promise((done) => { resolve = done; }) });
  const first = engine.activate("en-XA");
  expect(engine.getState().status).toBe("loading");
  await engine.activate("en");
  resolve({});
  await first;
  expect(engine.getState()).toMatchObject({ status: "ready", locale: "en" });
  expect(engine.i18n.locale).toBe("en");
});

test("failed load retains English and can retry", async () => {
  let attempt = 0;
  const engine = createLocalization({ development: true, loadCatalog: async () => {
    if (++attempt === 1) throw new Error("offline");
    return {};
  } });
  expect(await engine.activate("en-XA")).toMatchObject({ status: "failed", locale: "en" });
  expect(engine.t("common.actions.cancel")).toBe("Cancel");
  expect(await engine.activate("en-XA")).toMatchObject({ status: "ready", locale: "en-XA" });
  expect(engine.t("common.actions.cancel")).toBe("Cancel");
});

test.each(["external", "owner"])("%s cancellation ignores a loader that ignores abort", async (kind) => {
  let resolve!: (value: {}) => void;
  const engine = createLocalization({ development: true, loadCatalog: () => new Promise((done) => { resolve = done; }) });
  const controller = new AbortController();
  const pending = engine.activate("en-XA", controller.signal);
  if (kind === "external") controller.abort(); else engine.cancel();
  resolve({});
  expect(await pending).toMatchObject({ status: "ready", locale: "en" });
});

test("pseudo expands literal text while keeping interpolation and markup", async () => {
  const engine = createLocalization({ development: true });
  await engine.activate("en-XA");
  const translated = engine.t("common.greeting.hello", { name: "<Alex>" });
  expect(translated).toContain("<Alex>");
  expect(translated.length).toBeGreaterThan("Hello, <Alex>".length);
  expect(pseudoText("<strong>Hello</strong>")).toBe("<strong>Hëëllôô</strong>");
  expect(engine.t("common.items.count", { count: 2 })).toContain("2");
});

describe("catalog validation", () => {
  const descriptor = { id: "test.feature.message", message: "Hello {name}", comment: "Display name" };
  test.each([
    [[descriptor, descriptor], "Duplicate"],
    [[{ ...descriptor, message: "{count, plural, one {one}}" }], ""],
    [[{ ...descriptor, message: "{0}" }], "named"],
    [[{ ...descriptor, comment: "" }], "comment"],
  ])("reject invalid source %j", (input, message) => expect(() => validateDescriptors(input)).toThrow(message as string));
  test("typing and compiled catalogs derive deterministically from the same descriptor", () => {
    const first = generatedFiles([descriptor]);
    expect(first).toEqual(generatedFiles([descriptor]));
    expect(first["src/generated/Types.ts"]).toContain('"name": string | number');
    expect(compileMessageOrThrow(descriptor.message)).toEqual(["Hello ", ["name"]]);
  });
  test("completeness distinguishes translated and fallback-usable messages", () => {
    expect(completeness([descriptor], {})).toEqual({ total: 1, translated: 0, missing: [descriptor.id], usableWithEnglishFallback: true });
    expect(() => validateTranslation(descriptor.message, "Hello {other}")).toThrow("placeholder");
    expect(() => completeness([descriptor], { unknown: "Hello" })).toThrow("Unknown");
  });
});

test("browser core bundle excludes React, Node, compiler and tooling", async () => {
  const result = await Bun.build({ entrypoints: [new URL("../src/index.ts", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")], target: "browser", minify: true, sourcemap: "external",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  expect(result.success).toBe(true);
  for (const output of result.outputs) {
    if (output.kind === "sourcemap") {
      const map = JSON.parse(await output.text());
      expect(map.sources.filter((path: string) => /[\\/]react[\\/]|message-utils|[\\/]cli[\\/]|Catalogs\.ts|node:/.test(path))).toEqual([]);
      continue;
    }
    const code = await output.text();
    expect(code).not.toMatch(/node:|react|compileMessageOrThrow|Catalogs\.ts/);
  }
});

test("platform port exceptions retain offline English", async () => {
  const fail = () => { throw new Error("platform unavailable"); };
  const engine = createLocalization({ ports: { readPreference: fail, detect: fail, writePreference: fail } });
  expect(await engine.initialize()).toMatchObject({ status: "ready", locale: "en" });
  expect(await engine.activate("en")).toMatchObject({ status: "ready", locale: "en" });
  expect(engine.t("common.actions.cancel")).toBe("Cancel");
});

test("binding and Lingui resolve the app's single React installation", () => {
  const react = realpathSync(Bun.resolveSync("react", import.meta.dir));
  const linguiReact = dirname(Bun.resolveSync("@lingui/react", import.meta.dir));
  const app = new URL("../../../apps/agent-harness-app", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
  expect(realpathSync(Bun.resolveSync("react", linguiReact))).toBe(react);
  expect(realpathSync(Bun.resolveSync("react", app))).toBe(react);
});
