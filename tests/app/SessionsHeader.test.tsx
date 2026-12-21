import { describe, expect, test } from "bun:test";
import "./DomRegister";
import { renderToStaticMarkup } from "react-dom/server";

import { SessionsView } from "@agent-harness/app/features/operations/View";
import { SessionsHeader, searchable } from "@agent-harness/app/features/settings/SessionsHeader";

const header = (view: SessionsView, query = "", operator = true) =>
  renderToStaticMarkup(<SessionsHeader address="#/settings?tab=types" view={view} operator={operator} query={query} onQuery={() => undefined} />);

describe("the header that stays at the top of the Sessions settings", () => {
  test("is sticky and names where you are: settings, sessions, the view", () => {
    const html = header(SessionsView.MemoryCompaction);
    expect(html).toContain("sticky top-0");
    expect(html).toContain('aria-label="Where you are"');
    expect(html.indexOf("Settings")).toBeLessThan(html.indexOf("Sessions"));
    expect(html).toMatch(/data-slot="sessions-header-title">Memory &amp; Compaction</);
  });

  test("lists the views in order, with Memory & Compaction after General", () => {
    const html = header(SessionsView.General);
    const order = ["General", "Memory &amp; Compaction", "Operations", "Hooks", "Archived"].map((label) => html.indexOf(`aria-label="${label}"`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test.each([
    [SessionsView.General, true],
    [SessionsView.MemoryCompaction, true],
    [SessionsView.Operations, true],
    [SessionsView.Hooks, false],
    [SessionsView.Archived, false],
  ])("the search box on %s: %s", (view, shown) => {
    expect(searchable(view)).toBe(shown);
    expect(header(view).includes('aria-label="Search session settings"')).toBe(shown);
  });

  test("a search names the page Search results", () => {
    expect(header(SessionsView.Operations, "memory")).toContain(">Search results<");
    expect(header(SessionsView.Hooks, "memory")).toContain(">Hooks<");
  });
});
