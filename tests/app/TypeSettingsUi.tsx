import { afterEach, describe, expect, test } from "bun:test";

import { BrowserAccessProfileMode } from "../../packages/core/src/BrowserProfiles";
import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The sections of the Sessions tab (the session types editor), in the DOM on the demo world. Registered by `Ui.test.tsx`.

const connect = (): Connection & { updates: Record<string, unknown>[] } => {
  const demo = createDemoBackend({ validate: true });
  const updates: Record<string, unknown>[] = [];
  const update = demo.client.sessionTypes.settings.update.bind(demo.client.sessionTypes.settings);
  demo.client.sessionTypes.settings.update = ((params: Record<string, unknown>) => {
    updates.push(params);
    return update(params as never);
  }) as never;
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close(), updates };
};

async function openTypes(connection: Connection) {
  window.location.hash = "#/settings";
  const view = render(<App connection={connection} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "Sessions" })));
  const limits = await waitFor(() => view.getByRole("region", { name: "Limits" }));
  return {
    view,
    limits,
    steps: () => view.getByLabelText("Steps") as HTMLInputElement,
    noLimit: () => view.getByRole("switch", { name: "No limit on steps" }),
    save: () => view.getByRole("button", { name: "Save settings" }) as HTMLButtonElement,
    json: () => view.getByLabelText("Settings", { selector: "textarea" }) as HTMLTextAreaElement,
  };
}

export function typeSettingsTests(): void {
  describe("session types editor: limits and sections", () => {
    afterEach(() => cleanup());

    test("a stored null shows No limit: the switch is on and the number box is empty and off", async () => {
      const connection = connect();
      await connection.client.sessionTypes.settings.update({ code: "chat", config: { agent: { budget: { maxSteps: null } } } });
      const ui = await openTypes(connection);
      await waitFor(() => expect(ui.noLimit().getAttribute("aria-checked")).toBe("true"));
      expect(ui.steps().disabled).toBe(true);
      expect(ui.steps().value).toBe("");
    });

    test("nothing stored shows Unlimited for every limit: the engine's default is no limit", async () => {
      const ui = await openTypes(connect());
      await waitFor(() => expect(ui.noLimit().getAttribute("aria-checked")).toBe("true"));
      expect(ui.steps().placeholder).toBe("Unlimited");
      for (const name of ["time", "tokens", "cost", "side-call tokens"]) {
        expect(ui.view.getByRole("switch", { name: `No limit on ${name}` }).getAttribute("aria-checked")).toBe("true");
      }
    });

    test("switching to a number saves it with the version that was seen; No limit again saves null", async () => {
      const connection = connect();
      await connection.client.sessionTypes.settings.update({ code: "chat", config: { agent: { budget: { maxSteps: null } } } });
      const ui = await openTypes(connection);
      await waitFor(() => expect(ui.noLimit().getAttribute("aria-checked")).toBe("true"));
      connection.updates.length = 0;
      fireEvent.click(ui.noLimit());
      await waitFor(() => expect(ui.steps().disabled).toBe(false));
      fireEvent.change(ui.steps(), { target: { value: "25" } });
      fireEvent.click(ui.save());
      await waitFor(() => ui.view.getByText("Saved as version 3."));
      expect(connection.updates).toHaveLength(1);
      expect(connection.updates[0]).toMatchObject({ code: "chat", replace: true, expectedVersion: 2, config: { agent: { budget: { maxSteps: 25 } } } });
      // the form is rebuilt from the new version; switch the limit off again
      await waitFor(() => expect(ui.steps().value).toBe("25"));
      fireEvent.click(ui.noLimit());
      fireEvent.click(ui.save());
      await waitFor(() => ui.view.getByText("Saved as version 4."));
      expect(connection.updates[1]).toMatchObject({ expectedVersion: 3, config: { agent: { budget: { maxSteps: null } } } });
    });

    test.each([
      ["zero", "0", "Steps must be more than 0"],
      ["negative", "-3", "Steps must be more than 0"],
      ["fractional", "2.5", "Steps must be a whole number"],
      ["not a number", "many", "Steps must be a number"],
    ])("%s steps are refused in place and Save stays off", async (_name, typed, message) => {
      const ui = await openTypes(connect());
      await waitFor(() => expect(ui.steps().placeholder).toBe("Unlimited"));
      fireEvent.click(ui.noLimit());
      fireEvent.change(ui.steps(), { target: { value: typed } });
      await waitFor(() => ui.view.getByText(message));
      expect(ui.save().disabled).toBe(true);
      fireEvent.change(ui.steps(), { target: { value: "7" } });
      await waitUntilGone(() => ui.view.queryByText(message));
      expect(ui.save().disabled).toBe(false);
    });

    test("the Advanced JSON stays editable: a key no section shows is saved, and a limit typed there shows in the section", async () => {
      const connection = connect();
      const ui = await openTypes(connection);
      await waitFor(() => expect(ui.steps().placeholder).toBe("Unlimited"));
      connection.updates.length = 0;
      fireEvent.change(ui.json(), { target: { value: JSON.stringify({ agent: { budget: { maxSteps: 33 } }, feedback: { collect: false } }) } });
      await waitFor(() => expect(ui.steps().value).toBe("33"));
      fireEvent.click(ui.save());
      await waitFor(() => ui.view.getByText("Saved as version 2."));
      expect(connection.updates[0]).toMatchObject({ config: { agent: { budget: { maxSteps: 33 } }, feedback: { collect: false } } });
      // a form edit keeps the key the form does not know
      await waitFor(() => expect(ui.steps().value).toBe("33"));
      fireEvent.change(ui.steps(), { target: { value: "34" } });
      expect(JSON.parse(ui.json().value)).toEqual({ agent: { budget: { maxSteps: 34 } }, feedback: { collect: false } });
    });

    test("JSON that is not an object is refused in place and blocks Save", async () => {
      const ui = await openTypes(connect());
      await waitFor(() => expect(ui.steps().placeholder).toBe("Unlimited"));
      fireEvent.change(ui.json(), { target: { value: "[1]" } });
      await waitFor(() => ui.view.getByText("Settings must be a JSON object"));
      expect(ui.save().disabled).toBe(true);
    });

    test.each([
      [true, "reviewer"],
      [false, "off"],
    ])("the review switch set to %p saves delegation.review %p with the type", async (on, value) => {
      const connection = connect();
      if (!on) {
        await connection.client.sessionTypes.settings.update({ code: "chat", config: { delegation: { review: "reviewer" } } });
      }
      const ui = await openTypes(connection);
      const review = await waitFor(() => ui.view.getByRole("switch", { name: "Review finished tasks with a reviewer" }));
      await waitFor(() => expect(review.getAttribute("aria-checked")).toBe(on ? "false" : "true"));
      connection.updates.length = 0;
      fireEvent.click(review);
      fireEvent.click(ui.save());
      await waitFor(() => expect(connection.updates).toHaveLength(1));
      expect(connection.updates[0]).toMatchObject({ code: "chat", config: { delegation: { review: value } } });
    });

    test("a stale version is refused and shown as an alert, not lost", async () => {
      const connection = connect();
      const ui = await openTypes(connection);
      await waitFor(() => expect(ui.steps().placeholder).toBe("Unlimited"));
      // another writer saves first
      await connection.client.sessionTypes.settings.update({ code: "chat", config: { feedback: { collect: false } } });
      fireEvent.click(ui.noLimit());
      fireEvent.change(ui.steps(), { target: { value: "12" } });
      fireEvent.click(ui.save());
      await waitFor(() => ui.view.getByRole("alert"));
    });

    test("General holds Model, Approvals, Limits, Tools, then the Advanced box: what the Operations view holds is not there", async () => {
      const ui = await openTypes(connect());
      const order = [...ui.view.container.querySelectorAll("section[aria-label], details[data-slot=advanced]")]
        .map((node) => (node.tagName === "DETAILS" ? "Advanced" : node.getAttribute("aria-label")))
        .filter((name) => ["Model", "Approvals", "Automations", "Memory", "Session prompts", "Limits", "Tools", "Advanced"].includes(name ?? ""));
      expect(order).toEqual(["Model", "Approvals", "Limits", "Tools", "Advanced"]);
    });

    test("the Browser profile row lists the profiles, picking writes agent.browser.profile, a missing name is warned and clearing unsets it", async () => {
      const connection = connect();
      await connection.client.browserProfiles.put({ name: "News", mode: BrowserAccessProfileMode.AllowList, patterns: ["example.com"] });
      const ui = await openTypes(connection);
      const section = await waitFor(() => ui.view.getByRole("region", { name: "Browser access" }));
      fireEvent.click(within(section).getByRole("combobox", { name: "Browser profile" }));
      fireEvent.click(await waitFor(() => within(section).getByRole("option", { name: /News/ })));
      await waitFor(() => expect(JSON.parse(ui.json().value).agent.browser).toEqual({ profile: "News" }));
      fireEvent.change(ui.json(), { target: { value: JSON.stringify({ agent: { browser: { profile: "Gone" }, budget: { maxOutputTokens: 2048 } } }) } });
      await waitFor(() => within(section).getByText('Profile "Gone" does not exist: it adds no restriction'));
      fireEvent.click(within(section).getByRole("button", { name: "No profile" }));
      await waitFor(() => expect(JSON.parse(ui.json().value).agent.browser).toBeUndefined());
    });

    test("the rename switch moved to the Title card: it shows the stored value and saves operations.title.enabled with the type", async () => {
      const connection = connect();
      window.location.hash = "#/settings?tab=types&view=operations";
      const view = render(<App connection={connection} />);
      const rename = await waitFor(() => view.getByRole("switch", { name: "Title enabled" }));
      expect(rename.getAttribute("aria-checked")).toBe("false");
      connection.updates.length = 0;
      fireEvent.click(rename);
      fireEvent.click(view.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(connection.updates).toHaveLength(1));
      expect(connection.updates[0]).toMatchObject({ code: "chat", config: { operations: { title: { enabled: true } } } });
    });
  });
}
