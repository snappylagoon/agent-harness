import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

// The allowed applications list of Settings > Computer on the demo world: the list, the editor with its window check, and Delete.

releaseDom();
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());
const body = () => within(document.body);

const open = async (seed: readonly { name: string; description: string; mode: "allow_list" | "deny_list"; patterns: string[] }[] = []) => {
  const demo = createDemoBackend({ validate: true });
  for (const profile of seed) await demo.client.computerProfiles.put(profile);
  window.location.hash = "#/settings?tab=computer";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  await waitFor(() => view.getByRole("region", { name: "Computer" }));
  return { view, client: demo.client };
};

const row = (container: HTMLElement, id: string): HTMLElement | null => container.querySelector<HTMLElement>(`[data-profile="${id}"]`);
const save = () => body().getByRole("button", { name: "Save" }) as HTMLButtonElement;

describe("the computer profiles list", () => {
  test("a profile that exists is listed with its mode and pattern count", async () => {
    const ui = await open([{ name: "Office", description: "", mode: "allow_list", patterns: ["process:notepad.exe", "title:*report*"] }]);
    await waitFor(() => expect(row(ui.view.container, "office")).not.toBeNull());
    const line = row(ui.view.container, "office")!;
    expect(line.querySelector("[data-slot=mode]")!.textContent).toBe("Allow list");
    expect(line.querySelector("[data-slot=count]")!.textContent).toBe("2 patterns");
  });

  test("the attach note names the agent file key", async () => {
    const ui = await open();
    await waitFor(() => expect(ui.view.container.querySelector("[data-slot=profile-attach-note]")?.textContent).toContain("computer_profile"));
  });

  test("New, a pattern and Save add a row; a bad pattern blocks Save", async () => {
    const ui = await open();
    fireEvent.click(await ui.view.findByRole("button", { name: "New profile" }));
    expect(save().disabled).toBe(true);
    fireEvent.change(body().getByLabelText("Profile name"), { target: { value: "Bank" } });
    fireEvent.change(body().getByLabelText("Profile patterns"), { target: { value: "notepad.exe" } });
    expect(document.querySelector("[data-slot=patterns-error]")).not.toBeNull();
    expect(save().disabled).toBe(true);
    fireEvent.change(body().getByLabelText("Profile patterns"), { target: { value: "title:*bank*" } });
    fireEvent.change(body().getByLabelText("Sample window title"), { target: { value: "My Bank" } });
    expect(body().getByRole("status", { name: "Preview result" }).getAttribute("data-verdict")).toBe("refused");
    fireEvent.click(save());
    await waitFor(() => expect(row(ui.view.container, "bank")).not.toBeNull());
    expect(body().queryByRole("dialog")).toBeNull();
  });

  test("Delete asks, then removes the row", async () => {
    const ui = await open([{ name: "Office", description: "", mode: "deny_list", patterns: ["process:cmd.exe"] }]);
    fireEvent.click(await ui.view.findByRole("button", { name: "Delete Office" }));
    fireEvent.click(within(await body().findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(row(ui.view.container, "office")).toBeNull());
  });
});
