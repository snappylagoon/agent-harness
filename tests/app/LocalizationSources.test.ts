import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

// App-owned extraction inputs: keep feature boundaries explicit instead of excluding
// the whole app from migration checks. ICU compilation/coverage belongs to i18n.
const directory = join(import.meta.dir, `../../apps/${HARNESS_NAME}-app/src/locales`);
const namespaces = ["composer", "format", "notifications", "projects", "settings", "shell", "sidebar"];

test("pilot extraction sources have one owner per ID and translator context", () => {
  expect(readdirSync(directory).filter((file) => file.endsWith(".messages.json")).sort()).toEqual(namespaces.map((name) => `${name}.messages.json`));
  const seen = new Set<string>();
  for (const namespace of namespaces) {
    const descriptors = JSON.parse(readFileSync(join(directory, `${namespace}.messages.json`), "utf8")) as Array<{ id: string; message: string; comment: string }>;
    expect(descriptors.length).toBeGreaterThan(0);
    for (const descriptor of descriptors) {
      expect(descriptor.id.startsWith(`app.${namespace}.`)).toBe(true);
      expect(seen.has(descriptor.id)).toBe(false);
      seen.add(descriptor.id);
      expect(descriptor.message.trim()).not.toBe("");
      expect(descriptor.comment.trim()).not.toBe("");
      expect(descriptor.message).not.toMatch(/\{\d+(?:[,}])/);
    }
  }
});
