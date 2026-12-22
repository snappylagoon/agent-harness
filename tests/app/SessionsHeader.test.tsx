import { describe, expect, test } from "bun:test";
import "./DomRegister";
import { renderToStaticMarkup } from "react-dom/server";

import { SESSIONS_VIEWS, SessionsView } from "@agent-harness/app/features/operations/View";
import { SETTINGS_VIEWS } from "@agent-harness/app/features/operations/ViewScopes";
import { SessionsHeader, searchable } from "@agent-harness/app/features/settings/SessionsHeader";

const header = (view: SessionsView, query = "", operator = true, yaml = false) =>
  renderToStaticMarkup(<SessionsHeader address="#/settings?tab=types" view={view} operator={operator} query={query} onQuery={() => undefined} yaml={yaml} onYaml={() => undefined} typePicker={<span data-testid="type-picker" />} />);

describe("the header that stays at the top of the Sessions settings", () => {
  test("is sticky, opaque, has no breadcrumb and feathers below instead of a border", () => {
    const html = header(SessionsView.Memory);
    expect(html).toContain("sticky -top-6");
    expect(html).toContain("bg-background");
    expect(html).toContain("sessions-header-feather");
    expect(html).not.toContain("Where you are");
    expect(/data-slot="sessions-header" class="([^"]*)"/.exec(html)?.[1]).not.toContain("border-b");
  });

  test("a search shows the settings views in the order of the tabs", () => {
    expect(SETTINGS_VIEWS).toEqual(SESSIONS_VIEWS.filter((view) => SETTINGS_VIEWS.includes(view)));
  });

  test("lists a tab per operation after General, then Hooks and Archived", () => {
    const html = header(SessionsView.General);
    const order = ["General", "Title", "Decisions", "Memory", "Summaries", "Compaction", "Catalogue", "Hooks", "Archived"].map((label) => html.indexOf(`aria-label="${label}"`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test.each([
    [SessionsView.General, true],
    [SessionsView.Memory, true],
    [SessionsView.Compaction, true],
    [SessionsView.Summaries, true],
    [SessionsView.Title, true],
    [SessionsView.Decisions, true],
    [SessionsView.Catalogue, true],
    [SessionsView.Hooks, false],
    [SessionsView.Archived, false],
  ])("the search box, the type picker and the YAML switch on %s: %s", (view, shown) => {
    expect(searchable(view)).toBe(shown);
    expect(header(view).includes('aria-label="Search session settings"')).toBe(shown);
    expect(header(view).includes('data-testid="type-picker"')).toBe(shown);
    expect(header(view).includes(">YAML<")).toBe(shown);
  });

  test("the YAML switch is pressed when YAML shows, and the search box gives way to it", () => {
    const html = header(SessionsView.General, "", true, true);
    expect(html).toContain("aria-pressed=\"true\"");
    expect(html).not.toContain("Search session settings");
  });
});
