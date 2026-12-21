import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { SETTINGS_SEARCH_ACTIVE, SettingsCategory, SettingsFact, SettingsGroup, SettingsRow, SettingsSearchContext, matchesSearch } from "@agent-harness/app/features/settings/Group";


const page = renderToStaticMarkup(
  <SettingsCategory title="Limits" description="What one turn may spend.">
    <SettingsGroup>
      <SettingsRow label="Steps" htmlFor="steps" description="The most steps." source={<span>Default</span>} below={<p>wide</p>}>
        <input id="steps" />
      </SettingsRow>
      <SettingsFact label="Time">30 s</SettingsFact>
    </SettingsGroup>
  </SettingsCategory>,
);

describe("a category of settings", () => {
  test("is a region named by its title, with the description under it", () => {
    expect(page).toContain('<section aria-label="Limits"');
    expect(page.indexOf("<h3")).toBeLessThan(page.indexOf("What one turn may spend."));
    expect(page).toContain("text-muted-foreground\">What one turn may spend.");
  });

  test("joins its rows in one group with a line between them", () => {
    expect(page.match(/data-slot="settings-group"/g)).toHaveLength(1);
    expect(page).toContain("divide-y");
    expect(page.match(/data-slot="settings-row"/g)).toHaveLength(2);
  });

  test("puts the label and its help at the left and the inputs at the right, and what needs the width below", () => {
    const row = page.slice(page.indexOf('data-slot="settings-row"'), page.indexOf("Time"));
    expect(row.indexOf("for=\"steps\"")).toBeLessThan(row.indexOf("The most steps."));
    expect(row.indexOf("The most steps.")).toBeLessThan(row.indexOf("Default"));
    expect(row.indexOf("Default")).toBeLessThan(row.indexOf('<input id="steps"'));
    expect(row.indexOf('<input id="steps"')).toBeLessThan(row.indexOf("<p>wide</p>"));
    expect(row).toContain("justify-between");
  });

  test("a fact is a label and its value", () => {
    expect(page).toContain(">Time<");
    expect(page).toContain(">30 s<");
  });
});

describe("searching the settings", () => {
  const searched = (query: string) =>
    renderToStaticMarkup(
      <SettingsSearchContext.Provider value={query}>
        <SettingsCategory title="Compaction" description="Keeps the context small.">
          <SettingsGroup>
            <SettingsRow label="Compact above (tokens)" description="A fixed size." />
            <SettingsRow label="Recent turns kept" description="Kept as they are." />
          </SettingsGroup>
        </SettingsCategory>
        <SettingsCategory title="Memory" description="Facts it keeps.">
          <SettingsGroup>
            <SettingsRow label="Remember facts" />
          </SettingsGroup>
        </SettingsCategory>
      </SettingsSearchContext.Provider>,
    );
  const rows = (html: string): number => (html.match(/data-slot="settings-row"/g) ?? []).length;

  test.each([
    ["no query", "", 3],
    ["a word of a label", "remember", 1],
    ["a word of a description", "fixed size", 1],
    ["any letter case", "RECENT", 1],
    ["nothing", "zzz", 0],
    ["a category's title shows all its rows", "compaction", 2],
  ])("%s: %i rows show", (_name, query, count) => {
    expect(rows(searched(query))).toBe(count);
  });

  test("while searching, every category carries the rule that hides it when no row is left in it", () => {
    const html = searched("remember");
    const [compaction, memory] = html.split("<section").slice(1) as [string, string];
    expect(html.split(SETTINGS_SEARCH_ACTIVE.replace("&", "&amp;"))).toHaveLength(3);
    expect(compaction).not.toContain('data-slot="settings-row"');
    expect(memory).toContain('data-slot="settings-row"');
  });

  test("without a query no category carries the hiding rule", () => {
    expect(searched("")).not.toContain("has-[");
    expect(searched("")).not.toContain(":has(");
  });

  test.each([
    ["", "anything", true],
    ["  ", "anything", true],
    ["any", "Anything", true],
    ["zzz", "Anything", false],
  ])("matchesSearch(%j) on %j is %s", (query, text, expected) => {
    expect(matchesSearch(query, text)).toBe(expected);
  });
});
