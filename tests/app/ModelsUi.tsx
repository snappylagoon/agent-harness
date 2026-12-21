import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { LOCKED_HEADER } from "@agent-harness/app/features/settings/ScrollPages";

import { choosePopupOption, cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const wait = <T,>(find: () => T): Promise<T> => waitFor(find, { timeout: 5000 });

const MODELS = "#/settings?tab=models";

function open(hash: string, existing?: ReturnType<typeof createDemoBackend>) {
  const demo = existing ?? createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = hash;
  return { ...render(<App connection={connection} />), demo };
}
type View = ReturnType<typeof open>;

async function inMode(view: View, mode: "List view" | "Grid view"): Promise<void> {
  fireEvent.click(await wait(() => view.getByRole("button", { name: mode })));
}

const row = (view: View, id: string): Promise<HTMLElement> =>
  wait(() => {
    const found = view.container.querySelector<HTMLElement>(`[data-row="${id}"]`);
    if (found === null) {
      throw new Error(`no row ${id} yet`);
    }
    return found;
  });

const dialogForm = (name: string | RegExp): Promise<HTMLElement> =>
  wait(() => {
    const found = [...document.body.querySelectorAll<HTMLElement>("[data-slot=row-editor-dialog] form[aria-label]")].find((one) => (typeof name === "string" ? one.getAttribute("aria-label") === name : name.test(one.getAttribute("aria-label") ?? "")));
    if (found === undefined) {
      throw new Error("no form yet");
    }
    return found;
  });
const detail = (): Promise<HTMLElement> => wait(() => document.body.querySelector<HTMLElement>("[data-slot=detail-dialog]") ?? (() => { throw new Error("no detail yet"); })());
const noDialog = (): boolean => document.body.querySelector("[data-slot=row-editor-dialog], [data-slot=detail-dialog]") === null;

const plainCell = (target: HTMLElement): HTMLElement => (target.querySelector("td:nth-child(2)") ?? target.querySelector("p") ?? target) as HTMLElement;

const VIEWS = [
  ["models", MODELS, "acme/swift", "Models"],
  ["providers", `${MODELS}&view=providers`, "demo-cloud", "Providers"],
  ["provider models", `${MODELS}&view=provider_models`, "demo-cloud:acme.swift-v1", "Provider models"],
] as const;

export function modelsTests(): void {
  describe("the Models tab", () => {
    afterEach(() => cleanup());

    test.each(VIEWS)("the %s view is a table with a locked header, and a grid of cards", async (_name, hash, id, label) => {
      const view = open(hash);
      await inMode(view, "List view");
      const table = await wait(() => view.getByRole("table", { name: `${label} list` }));
      expect(table.closest("[data-slot=scroll-pages]")!.className).toContain(LOCKED_HEADER);
      expect(table.querySelector("[data-slot=table-header]")).not.toBeNull();
      expect((await row(view, id)).tagName).toBe("TR");
      await inMode(view, "Grid view");
      const grid = await wait(() => view.container.querySelector<HTMLElement>(`ul[aria-label="${label} grid"]`)!);
      expect(grid.closest("[data-slot=scroll-pages]")).not.toBeNull();
      expect((await row(view, id)).tagName).toBe("LI");
    });

    const SEED = [
      { kind: "lab", op: "upsert", id: "anthropic", patch: { name: "Anthropic" } },
      { kind: "model", op: "upsert", id: "anthropic/claude-x", patch: { name: "Claude X", context_length: 200000, architecture: { input_modalities: ["text"], output_modalities: ["text"] } } },
      { kind: "provider", op: "upsert", id: "openrouter", patch: { protocol: "openrouter", connection: { base_url: "https://openrouter.ai/api/v1" } } },
      { kind: "link", op: "upsert", id: "openrouter:anthropic/claude-x", patch: { provider: "openrouter", model: "anthropic/claude-x" } },
    ] as const;
    const keysIn = (element: HTMLElement): string[] => [...element.querySelectorAll("[data-ai-mark]")].map((mark) => mark.querySelector("img")?.getAttribute("data-ai-icon") ?? "");

    test.each([
      ["a model shows its lab, in the name and the Lab column", MODELS, "anthropic/claude-x", ["anthropic", "anthropic"]],
      ["a model of an unknown lab keeps the letter", MODELS, "acme/swift", ["", ""]],
      ["a provider shows its own icon and the served model icon", `${MODELS}&view=providers`, "openrouter", ["openrouter", "anthropic"]],
      ["a provider and models without known icons use the fallback", `${MODELS}&view=providers`, "demo-cloud", ["", "", ""]],
      ["a provider model shows the lab of its model and the icon of its provider", `${MODELS}&view=provider_models`, "openrouter:anthropic/claude-x", ["anthropic", "openrouter"]],
      ["a provider model of unknown ids keeps the letters", `${MODELS}&view=provider_models`, "demo-cloud:acme.swift-v1", ["", ""]],
    ])("icons: %s", async (_label, hash, id, expected) => {
      const demo = createDemoBackend({ validate: true });
      await demo.client.modelCatalogue.apply({ ops: [...SEED] });
      const view = open(hash, demo);
      await inMode(view, "List view");
      expect(keysIn(await row(view, id))).toEqual(expected);
    });

    test("the Models view names the lab in a column and in a badge, and searches", async () => {
      const view = open(MODELS);
      await inMode(view, "List view");
      const swift = await row(view, "acme/swift");
      expect(swift.textContent).toContain("Acme");
      expect(swift.textContent).toContain("200,000");
      expect(swift.textContent).toContain("text, image");
      expect(swift.textContent).toContain("served by 1 provider");
      expect(within(swift).getByText("Enabled", { exact: true }).parentElement?.querySelector("svg")).not.toBeNull();
      expect(within(swift).getByLabelText("Token limits").querySelector("dd")).toBeNull();
      fireEvent.change(view.getByLabelText("Search models"), { target: { value: "northwind" } });
      await waitUntilGone(() => view.container.querySelector("[data-row='acme/swift']"));
      expect(view.container.querySelector("[data-row='northwind/open']")).not.toBeNull();
    });

    test("provider model choices use a popup and a boolean switch can restore its default", async () => {
      const target = "demo-cloud:acme.swift-v1";
      const view = open(`${MODELS}&view=provider_models`);
      await inMode(view, "List view");
      const link = await row(view, target);
      expect(within(link).getByText("Enabled")).toBeTruthy();
      fireEvent.click(within(link).getByRole("button", { name: `Edit ${target}` }));
      const form = within(await dialogForm(`Edit ${target}`));
      const enabled = form.getByRole("switch", { name: "Enabled" });
      expect(enabled.getAttribute("aria-checked")).toBe("true");
      await choosePopupOption(form.getByRole("combobox", { name: "Model", exact: true }), "Acme Deep");
      fireEvent.click(enabled);
      expect(enabled.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(form.getByRole("button", { name: "Reset Enabled to default" }));
      expect(enabled.getAttribute("aria-checked")).toBe("true");
      const apply = spyOn(view.demo.client.modelCatalogue, "apply");
      fireEvent.click(form.getByRole("button", { name: "Save" }));
      await wait(() => expect(apply.mock.calls[0]?.[0].ops).toEqual([
        { kind: "link", op: "upsert", id: target, patch: { model: "acme/deep" } },
        { kind: "link", op: "unset", id: target, patch: { enabled: null } },
      ]));
    });

    test.each(["List view", "Grid view"] as const)("(%s) a click on a row opens the editor in a dialog, and the page has no inline form", async (mode) => {
      const view = open(MODELS);
      await inMode(view, mode);
      const swift = await row(view, "acme/swift");
      expect(document.body.querySelector("form[data-slot=row-editor]")).toBeNull();
      fireEvent.click(plainCell(swift));
      const form = await dialogForm("Edit Acme Swift");
      expect(view.container.querySelector("form[data-slot=row-editor]")).toBeNull();
      expect(form.closest("[data-slot=row-editor-dialog]")).not.toBeNull();
    });

    test.each(["List view", "Grid view"] as const)("(%s) the View button opens the read-only view, never the editor; its fields say the id, origin and state and show no secret", async (mode) => {
      const view = open(`${MODELS}&view=providers`);
      await inMode(view, mode);
      fireEvent.click(within(await row(view, "demo-cloud")).getByRole("button", { name: "View demo-cloud" }));
      const dialog = await detail();
      expect(within(dialog).getByText("Id")).toBeTruthy();
      expect(within(dialog).getByText("Origin")).toBeTruthy();
      expect(within(dialog).getByText("State")).toBeTruthy();
      expect(within(dialog).getByText("Credential").nextElementSibling!.textContent).toMatch(/^(Set|Not set)/);
      expect(document.body.querySelector("[data-slot=row-editor-dialog]")).toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "YAML" }));
      expect(within(dialog).getByLabelText("YAML of the row").textContent).toContain("id: demo-cloud");
      fireEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
      await dialogForm("Edit demo-cloud");
    });

    test.each(["List view", "Grid view"] as const)("(%s) a click on an action button does only that action: it opens no dialog by itself", async (mode) => {
      const view = open(`${MODELS}&view=providers`);
      await inMode(view, mode);
      const cloud = await row(view, "demo-cloud");
      fireEvent.click(within(cloud).getByRole("button", { name: "Test connection" }));
      await wait(() => within(cloud).getByLabelText("Checks"));
      expect(noDialog()).toBe(true);
    });

    test("editing a shipped model saves through model_catalogue.apply with only the changed field, shows Patched, and Reset gives it back", async () => {
      const view = open(MODELS);
      await inMode(view, "List view");
      const apply = spyOn(view.demo.client.modelCatalogue, "apply");
      fireEvent.click(within(await row(view, "acme/swift")).getByRole("button", { name: "Edit Acme Swift" }));
      const form = await dialogForm("Edit Acme Swift");
      fireEvent.change(within(form).getByLabelText("Input price (USD per million tokens)"), { target: { value: "3" } });
      fireEvent.click(within(form).getByRole("button", { name: "YAML" }));
      expect(within(form).getByLabelText("YAML of the row").textContent).toContain('prompt: "0.000003"');
      fireEvent.click(within(form).getByRole("button", { name: "Form" }));
      expect((within(form).getByLabelText("Input price (USD per million tokens)") as HTMLInputElement).value).toBe("3");
      fireEvent.click(within(form).getByRole("button", { name: "Save" }));
      await wait(() => expect(within(view.container.querySelector<HTMLElement>("[data-row='acme/swift']")!).getByText("Patched")).toBeTruthy());
      expect(apply).toHaveBeenCalledTimes(1);
      const ops = (apply.mock.calls[0]![0] as { ops: { kind: string; op: string; id: string; patch: unknown }[] }).ops;
      expect(ops).toEqual([{ kind: "model", op: "upsert", id: "acme/swift", patch: { pricing: { prompt: "0.000003" } } }]);
      await waitUntilGone(() => document.body.querySelector("[data-slot=row-editor-dialog] form"));
      fireEvent.click(within(view.container.querySelector<HTMLElement>("[data-row='acme/swift']")!).getByRole("button", { name: "Reset Acme Swift" }));
      await wait(() => expect(view.container.querySelector("[data-row='acme/swift']")!.getAttribute("data-origin")).toBe("shipped"));
    });

    test("the host's refusal is shown in the dialog, which stays open with the person's input", async () => {
      const view = open(MODELS);
      const apply = spyOn(view.demo.client.modelCatalogue, "apply").mockRejectedValueOnce(new Error("the host said no"));
      fireEvent.click(within(await row(view, "acme/swift")).getByRole("button", { name: "Edit Acme Swift" }));
      const form = await dialogForm("Edit Acme Swift");
      fireEvent.change(within(form).getByLabelText("Input price (USD per million tokens)"), { target: { value: "3" } });
      fireEvent.click(within(form).getByRole("button", { name: "Save" }));
      await wait(() => within(form).getByText(/the host said no/));
      expect(within(form).getByLabelText("Input price (USD per million tokens)")).toHaveProperty("value", "3");
      expect(apply).toHaveBeenCalledTimes(1);
    });

    test("closing a form with changes asks first; Keep editing keeps it, Discard drops it; a clean form closes at once", async () => {
      const view = open(MODELS);
      fireEvent.click(within(await row(view, "acme/swift")).getByRole("button", { name: "Edit Acme Swift" }));
      let form = await dialogForm("Edit Acme Swift");
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
      await waitUntilGone(() => document.body.querySelector("[data-slot=row-editor-dialog] form"));
      fireEvent.click(within(await row(view, "acme/swift")).getByRole("button", { name: "Edit Acme Swift" }));
      form = await dialogForm("Edit Acme Swift");
      fireEvent.change(within(form).getByLabelText("Window (tokens)"), { target: { value: "1234" } });
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
      const ask = await wait(() => within(document.body).getByRole("alertdialog"));
      expect(within(ask).getByText("Discard your changes?")).toBeTruthy();
      fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
      await waitUntilGone(() => document.body.querySelector("[data-slot=alert-dialog-content]"));
      expect(within(form).getByLabelText("Window (tokens)")).toHaveProperty("value", "1234");
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
      fireEvent.click(within(await wait(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Discard" }));
      await waitUntilGone(() => document.body.querySelector("[data-slot=row-editor-dialog] form"));
    });

    test("Save is off while the local check fails, and a key-looking credential is refused in place", async () => {
      const view = open(`${MODELS}&view=providers`);
      fireEvent.click(within(await row(view, "local")).getByRole("button", { name: "Edit local" }));
      const form = await dialogForm("Edit local");
      fireEvent.change(within(form).getByLabelText("Credential reference"), { target: { value: "sk-ant-1234567890" } });
      expect(within(form).getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
      expect(within(form).getByLabelText("Problems with the form").textContent).toContain("looks like a key");
    });

    test("the Providers view tests a connection and lists the provider's links", async () => {
      const view = open(`${MODELS}&view=providers`);
      await inMode(view, "List view");
      const cloud = await row(view, "demo-cloud");
      expect(cloud.textContent).toContain("eu-west-1");
      const links = within(cloud).getByRole("list", { name: "Provider models of demo-cloud" });
      expect(within(links).getByRole("button", { name: /Acme Swift.*acme.swift-v1/ })).toBeTruthy();
      fireEvent.click(within(cloud).getByRole("button", { name: "Test connection" }));
      const checks = await wait(() => within(cloud).getByLabelText("Checks"));
      expect(checks.textContent).toContain("Passed: reachable");
    });

    test("the Provider models form shows what is inherited next to the override, and Reset to inherited empties the override", async () => {
      const view = open(`${MODELS}&view=provider_models`);
      fireEvent.click(within(await row(view, "demo-cloud:acme.swift-v1")).getByRole("button", { name: /^Edit / }));
      const form = await dialogForm(/^Edit /);
      const price = form.querySelector<HTMLElement>("[data-field='pricing.prompt']")!;
      expect(price.getAttribute("data-overridden")).toBe("true");
      expect(within(price).getByLabelText("Input price (USD per million tokens)")).toHaveProperty("value", "0.8");
      const wide = form.querySelector<HTMLElement>("[data-field='context_length']")!;
      expect(wide.querySelector("[data-slot=inherited]")!.textContent).toContain("200000");
      expect(wide.querySelector("[data-slot=inherited]")!.textContent).toContain("the model");
      fireEvent.click(within(price).getByRole("button", { name: "Reset Input price (USD per million tokens) to inherited" }));
      expect(within(price).getByLabelText("Input price (USD per million tokens)")).toHaveProperty("value", "");
    });

    test("serving a model from a provider opens a provider model form with the model preset, and Cancel needs no question", async () => {
      const view = open(MODELS);
      fireEvent.click(within(await row(view, "acme/deep")).getByRole("button", { name: "Serve Acme Deep from a provider" }));
      await wait(() => expect(window.location.hash).toBe("#/settings?tab=models&view=provider_models"));
      const form = await dialogForm("Add provider model");
      expect(within(form).getByRole("combobox", { name: "Model", exact: true }).querySelector("[data-slot=select-value]")?.textContent).toBe("Acme Deep");
      fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
      await waitUntilGone(() => document.body.querySelector("[data-slot=row-editor-dialog] form"));
    });

    test("the toggle keeps the view in the address and the other parameters", async () => {
      const view = open(MODELS);
      await row(view, "acme/swift");
      fireEvent.click(within(view.getByRole("group", { name: "Models view" })).getByRole("button", { name: "Providers" }));
      await wait(() => expect(window.location.hash).toBe("#/settings?tab=models&view=providers"));
      await row(view, "demo-cloud");
      fireEvent.click(within(view.getByRole("group", { name: "Models view" })).getByRole("button", { name: "Models" }));
      await wait(() => expect(window.location.hash).toBe(MODELS));
    });
  });

  describe("the Models and usage screen", () => {
    afterEach(() => cleanup());

    test("each table has a locked header in a box of its own, and a click on a model row opens its detail", async () => {
      const view = open("#/models");
      const model = await wait(() => view.container.querySelector<HTMLElement>("tr[data-model]") ?? (() => { throw new Error("no model row yet"); })());
      const boxes = [...view.container.querySelectorAll<HTMLElement>("[data-slot=scroll-pages]")];
      expect(boxes.length).toBeGreaterThanOrEqual(1);
      for (const box of boxes) {
        expect(box.className).toContain(LOCKED_HEADER);
      }
      expect(model.closest("[data-slot=scroll-pages]")).not.toBeNull();
      fireEvent.click(model.querySelector("td:nth-child(3)")!);
      const dialog = await detail();
      for (const label of ["Address", "Name", "Capabilities", "Prices per million tokens", "Discount", "Enabled", "Deprecated"]) {
        expect(within(dialog).getByText(label)).toBeTruthy();
      }
      expect(dialog.textContent).toContain(model.dataset["model"]!);
    });
  });
}
