import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { closeInspect } from "@agent-harness/app/features/inspect/Inspect";
import { SkillReferenceSource, SkillReferenceStatus } from "../../packages/core/src/SkillReferences";

// What a skill refers to, in the app (docs/TOOL_GROUPS.md, "Skill references in the app") on the demo world: the badge of a skill row, the References section of its
// inspect dialog and the "Used by skills" line of the Tools tab.

releaseDom();
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  closeInspect();
  cleanup();
});

const open = (tab: string) => {
  const demo = createDemoBackend({ validate: true });
  window.location.hash = `#/settings?tab=${tab}`;
  return render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
};
const body = () => within(document.body);

describe("the Skills tab", () => {
  test("a skill with references that are not usable carries the broken count; one without carries none", async () => {
    const view = open("skills");
    const region = await waitFor(() => view.getByRole("region", { name: "Skills in use" }));
    const row = await waitFor(() => region.querySelector<HTMLElement>("[data-skill=pdf-report]") ?? (() => { throw new Error("no row"); })());
    expect(within(row).getByTitle("3 references are not usable").textContent).toBe("3");
    expect(region.querySelector("[data-skill=house-style] [data-slot=broken-references]")).toBeNull();
  });

  test("the inspect dialog lists each reference with its status and source, and each chip links to where it is listed", async () => {
    const view = open("skills");
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Inspect pdf-report" })));
    const references = await waitFor(() => body().getByRole("region", { name: "References" }));
    const chip = (id: string) => references.querySelector<HTMLElement>(`[data-reference="${id}"]`)!;
    expect(["write_note", "write_file", "bash", "search", "docs", "files"].map((id) => [id, chip(id).dataset.status, chip(id).dataset.source])).toEqual([
      ["write_note", SkillReferenceStatus.Found, SkillReferenceSource.Declared],
      ["write_file", SkillReferenceStatus.Missing, SkillReferenceSource.Declared],
      ["bash", SkillReferenceStatus.Found, SkillReferenceSource.Detected],
      ["search", SkillReferenceStatus.Ambiguous, SkillReferenceSource.Declared],
      ["docs", SkillReferenceStatus.Found, SkillReferenceSource.Declared],
      ["files", SkillReferenceStatus.Disabled, SkillReferenceSource.Detected],
    ]);
    expect(chip("write_file").querySelector("a")!.getAttribute("href")).toBe("#/settings?tab=tools&search=write_file");
    expect(chip("docs").querySelector("a")!.getAttribute("href")).toBe("#/settings?tab=mcp");
    expect(chip("search").textContent).toContain("docs___search or web___search");
  });

  test("a skill that refers to nothing says so", async () => {
    const view = open("skills");
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Inspect house-style" })));
    expect((await waitFor(() => body().getByRole("region", { name: "References" }))).textContent).toContain("It refers to no tool or MCP server.");
  });
});

describe("the Tools tab", () => {
  test.each([
    ["write_note", true],
    ["bash", true],
    ["current_time", false],
  ])("the tool %s shows 'Used by skills': %p", async (tool, used) => {
    const view = open("tools");
    const row = await waitFor(() => view.container.querySelector<HTMLElement>(`[data-tool=${tool}]`) ?? (() => { throw new Error("no row"); })());
    if (used) {
      const line = await waitFor(() => row.querySelector("[data-slot=used-by-skills]")!);
      expect(line.textContent).toContain("Used by skills:pdf-report");
    } else {
      await new Promise((done) => setTimeout(done, 50));
      expect(row.querySelector("[data-slot=used-by-skills]")).toBeNull();
    }
  });

  test("the search parameter seeds the search box", async () => {
    window.location.hash = "#/settings?tab=tools&search=current_time";
    const demo = createDemoBackend({ validate: true });
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
    await waitFor(() => expect(view.container.querySelector("[data-tool=current_time]")).not.toBeNull());
    expect(view.container.querySelector("[data-tool=bash]")).toBeNull();
  });
});
