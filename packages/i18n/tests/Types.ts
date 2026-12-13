import type { Localization } from "../src";

/** Compile-only consumer contract: no duplicated per-message signature table. */
export function verifyTranslationTypes(engine: Localization) {
  engine.t("common.actions.cancel");
  engine.t("common.greeting.hello", { name: "Alex" });
  engine.t("common.items.count", { count: 2 });
  // @ts-expect-error Unknown semantic IDs cannot be translated.
  engine.t("unknown.feature.message");
  // @ts-expect-error Named interpolation is required.
  engine.t("common.greeting.hello");
  // @ts-expect-error Plural operands must be numeric.
  engine.t("common.items.count", { count: "2" });
  // @ts-expect-error Placeholder names derive from ICU source.
  engine.t("common.greeting.hello", { username: "Alex" });
}
