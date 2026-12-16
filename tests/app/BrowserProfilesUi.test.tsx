import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { BrowserAccessProfileMode } from "../../packages/core/src/BrowserProfiles";

// The Browser profiles tab (docs/APP.md, "Browser profiles tab") on the demo world: the list, the editor, its inline checks and preview, and Delete.

releaseDom();
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

const body = () => within(document.body);

const open = async (seed: readonly { name: string; description: string; mode: "allow_list" | "deny_list"; patterns: string[] }[] = []) => {
  const demo = createDemoBackend({ validate: true });
  for (const profile of seed) await demo.client.browserProfiles.put(profile);
  window.location.hash = "#/settings?tab=browser-profiles";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  const region = await waitFor(() => view.getByRole("region", { name: "Browser profiles" }));
  return { region, client: demo.client };
};

const row = (region: HTMLElement, id: string): HTMLElement | null => region.querySelector<HTMLElement>(`[data-profile="${id}"]`);

function fill(name: string, patterns: string, mode: string = BrowserAccessProfileMode.DenyList): void {
  fireEvent.change(body().getByLabelText("Profile name"), { target: { value: name } });
  fireEvent.change(body().getByLabelText("Profile mode"), { target: { value: mode } });
  fireEvent.change(body().getByLabelText("Profile patterns"), { target: { value: patterns } });
}

const save = () => body().getByRole("button", { name: "Save" }) as HTMLButtonElement;

describe("the Browser profiles tab", () => {
  test("a profile that exists is listed with its mode and pattern count", async () => {
    const ui = await open([{ name: "Docs only", description: "Reading", mode: BrowserAccessProfileMode.AllowList, patterns: ["docs.example.com", "*.example.org"] }]);
    await waitFor(() => expect(row(ui.region, "docs-only")).not.toBeNull());
    const line = row(ui.region, "docs-only")!;
    expect(line.querySelector("[data-slot=mode]")!.textContent).toBe("Allow list");
    expect(line.querySelector("[data-slot=count]")!.textContent).toBe("2 patterns");
  });

  test("New opens the editor and Save adds a row", async () => {
    const ui = await open();
    fireEvent.click(within(ui.region).getByRole("button", { name: "New profile" }));
    expect(save().disabled).toBe(true);
    fill("No ads", "ads.example.com");
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() => expect(row(ui.region, "no-ads")).not.toBeNull());
    expect(body().queryByRole("dialog")).toBeNull();
  });

  test.each([
    ["a name with no letter or digit", "--", "example.com", "name-error"],
    ["a pattern that is not a host", "Bad", "https://example.com/x", "patterns-error"],
  ])("%s is refused inline and blocks Save", async (_why, name, patterns, slot) => {
    const ui = await open();
    fireEvent.click(within(ui.region).getByRole("button", { name: "New profile" }));
    fill(name, patterns);
    expect(document.querySelector(`[data-slot=${slot}]`)).not.toBeNull();
    expect(save().disabled).toBe(true);
  });

  test("an allow list with no site is warned", async () => {
    const ui = await open();
    fireEvent.click(within(ui.region).getByRole("button", { name: "New profile" }));
    fill("Nothing", "", BrowserAccessProfileMode.AllowList);
    expect(document.querySelector("[data-slot=empty-allow-warning]")).not.toBeNull();
  });

  test.each([
    ["a listed host on a deny list", BrowserAccessProfileMode.DenyList, "https://ads.example.com/a", "refused", "denied"],
    ["another host on a deny list", BrowserAccessProfileMode.DenyList, "https://example.org/", "allowed", "allowed"],
    ["another host on an allow list", BrowserAccessProfileMode.AllowList, "https://example.org/", "refused", "not_in_allow_list"],
    ["a local address, whatever the profile", BrowserAccessProfileMode.DenyList, "http://localhost:3000/", "refused", "public_origin"],
  ])("the preview of %s", async (_why, mode, url, verdict, rule) => {
    const ui = await open();
    fireEvent.click(within(ui.region).getByRole("button", { name: "New profile" }));
    fill("Preview", "ads.example.com", mode);
    fireEvent.change(body().getByLabelText("Sample URL"), { target: { value: url } });
    const result = body().getByRole("status", { name: "Preview result" });
    expect(result.getAttribute("data-verdict")).toBe(verdict);
    expect(result.getAttribute("data-rule")).toBe(rule);
  });

  test("Delete asks first and then removes the row", async () => {
    const ui = await open([{ name: "Gone", description: "", mode: BrowserAccessProfileMode.DenyList, patterns: ["x.example.com"] }]);
    const line = await waitFor(() => row(ui.region, "gone")!);
    fireEvent.click(within(line).getByRole("button", { name: "Delete Gone" }));
    expect(row(ui.region, "gone")).not.toBeNull();
    fireEvent.click(await waitFor(() => body().getByRole("button", { name: "Delete" })));
    await waitUntilGone(() => row(ui.region, "gone"));
  });
});
