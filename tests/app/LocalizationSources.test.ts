import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import ts from "typescript-ast";

// App-owned extraction inputs: keep feature boundaries explicit instead of excluding
// the whole app from migration checks. ICU compilation/coverage belongs to i18n.
const directory = join(import.meta.dir, `../../apps/${HARNESS_NAME}-app/src/locales`);
const namespaces = ["browser-consent", "composer", "format", "notifications", "projects", "settings", "shell", "sidebar", "voice"];

// Presence indicators live with the notifications feature.
const extraPrefixes: Record<string, string[]> = { notifications: ["presence"] };

test("pilot extraction sources have one owner per ID and translator context", () => {
  expect(readdirSync(directory).filter((file) => file.endsWith(".messages.json")).sort()).toEqual(namespaces.map((name) => `${name}.messages.json`));
  const seen = new Set<string>();
  for (const namespace of namespaces) {
    const descriptors = JSON.parse(readFileSync(join(directory, `${namespace}.messages.json`), "utf8")) as Array<{ id: string; message: string; comment: string }>;
    expect(descriptors.length).toBeGreaterThan(0);
    for (const descriptor of descriptors) {
      const owned = [namespace, ...(extraPrefixes[namespace] ?? [])].map((name) => `app.${name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())}.`);
      expect(owned.some((prefix) => descriptor.id.startsWith(prefix))).toBe(true);
      expect(seen.has(descriptor.id)).toBe(false);
      seen.add(descriptor.id);
      expect(descriptor.message.trim()).not.toBe("");
      expect(descriptor.comment.trim()).not.toBe("");
      expect(descriptor.message).not.toMatch(/\{\d+(?:[,}])/);
    }
  }
});

const pilotSources = [
  "layout/ShellNavigation.tsx", "features/sidebar/SidebarFrame.tsx", "features/sidebar/NavBar.tsx",
  "features/sidebar/ProjectSelector.tsx", "screens/projects/ProjectsScreen.tsx", "features/board/ProjectTasksView.tsx",
  "features/notifications/Inbox.tsx", "features/settings/SettingsSidebar.tsx", "features/localization/LanguageSettings.tsx",
  "features/chat/Composer.tsx", "features/chat/ComposerMenu.tsx", "features/chat/StopButton.tsx",
];

test.each(pilotSources)("migrated pilot labels in %s use catalog expressions", (file) => {
  const source = ts.createSourceFile(file, readFileSync(join(directory, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const literals: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && ["aria-label", "label", "title", "placeholder"].includes(node.name.getText(source)) && node.initializer && ts.isStringLiteral(node.initializer)) {
      literals.push(node.getText(source));
    }
    if (ts.isJsxText(node) && /[a-z]/i.test(node.text)) {
      const text = node.text.trim();
      // Product monogram and physical key legends are identifiers, not messages.
      const keyLegend = ts.isJsxElement(node.parent) && node.parent.openingElement.tagName.getText(source) === "Kbd";
      const monogram = file === "layout/ShellNavigation.tsx" && text === "AH";
      if (!keyLegend && !monogram) literals.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(literals).toEqual([]);
});
