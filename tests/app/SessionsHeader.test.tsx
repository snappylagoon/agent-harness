import { describe, expect, test } from "bun:test";
import "./DomRegister";
import { renderToStaticMarkup } from "react-dom/server";

import { SessionsView } from "@agent-harness/app/features/operations/View";
import { SessionsHeader, searchable } from "@agent-harness/app/features/settings/SessionsHeader";

const header = (view: SessionsView, query = "", operator = true) =>
  renderToStaticMarkup(<SessionsHeader address="#/settings?tab=types" view={view} operator={operator} query={query} onQuery={() => undefined} />);

describe("the header that stays at the top of the Sessions settings", () => {
  test("is sticky, opaque, has no breadcrumb and feathers below instead of a border", () => {
    const html = header(SessionsView.Memory);
    expect(html).toContain("sticky -top-6");
    expect(html).toContain("bg-background");
    expect(html).toContain("sessions-header-feather");
    expect(html).not.toContain("Where you are");
    expect(html).not.toContain("border-b");
  });

  test("lists the views in order, with Memory and Compaction after General", () => {
    const html = header(SessionsView.General);
    const order = ["General", "Memory", "Compaction", "Operations", "Hooks", "Archived"].map((label) => html.indexOf(`aria-label="${label}"`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test.each([
    [SessionsView.General, true],
    [SessionsView.Memory, true],
    [SessionsView.Compaction, true],
    [SessionsView.Operations, true],
    [SessionsView.Hooks, false],
    [SessionsView.Archived, false],
  ])("the search box on %s: %s", (view, shown) => {
    expect(searchable(view)).toBe(shown);
    expect(header(view).includes('aria-label="Search session settings"')).toBe(shown);
  });

});
