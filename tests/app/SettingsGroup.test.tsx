import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { SettingsCategory, SettingsFact, SettingsGroup, SettingsRow } from "@agent-harness/app/features/settings/Group";

// The grouped rows of the settings pages: a category with a title and a lighter description, one joined group, each row a label at the left and its inputs at the right.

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
