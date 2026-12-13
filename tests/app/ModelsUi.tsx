import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The Models tab in the DOM, on the demo world: one test per view, and the toggle that keeps the view in the address. Registered by `Ui.test.tsx`.

// the first render of the app is slow on a busy machine
const wait = <T,>(find: () => T): Promise<T> => waitFor(find, { timeout: 5000 });

// role queries walk the whole page and are slow in happy-dom: the form is found by its label
const formOf = (view: ReturnType<typeof open>, name: string | RegExp): Promise<HTMLElement> =>
  wait(() => {
    const found = [...view.container.querySelectorAll<HTMLElement>("form[aria-label]")].find((one) => (typeof name === "string" ? one.getAttribute("aria-label") === name : name.test(one.getAttribute("aria-label") ?? "")));
    if (found === undefined) {
      throw new Error("no form yet");
    }
    return found;
  });

const MODELS = "#/settings?tab=models";

function open(hash: string) {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = hash;
  return render(<App connection={connection} />);
}

const row = async (view: ReturnType<typeof open>, id: string): Promise<HTMLElement> =>
  wait(() => {
    const found = view.container.querySelector<HTMLElement>(`[data-row="${id}"]`);
    if (found === null) {
      throw new Error(`no row ${id} yet`);
    }
    return found;
  });

export function modelsTests(): void {
  describe("the Models tab", () => {
    afterEach(() => cleanup());

    test("the Models view groups the cards by lab, says how many providers serve each, and searches", async () => {
      const view = open(MODELS);
      const swift = await row(view, "acme/swift");
      expect(swift.textContent).toContain("200k window");
      expect(swift.textContent).toContain("text, image");
      expect(swift.textContent).toContain("served by 1 provider");
      expect(view.getByRole("region", { name: "Acme" })).toBeTruthy();
      expect(view.getByRole("region", { name: "Northwind" })).toBeTruthy();
      fireEvent.change(view.getByLabelText("Search models"), { target: { value: "northwind" } });
      await wait(() => expect(view.container.querySelector("[data-row='acme/swift']")).toBeNull());
      expect(view.container.querySelector("[data-row='northwind/open']")).not.toBeNull();
    });

    test("editing a shipped model writes a patch, shows Patched, and Reset gives it back", async () => {
      const view = open(MODELS);
      const swift = await row(view, "acme/swift");
      fireEvent.click(within(swift).getByRole("button", { name: "Edit Acme Swift" }));
      const form = await formOf(view, "Edit Acme Swift");
      fireEvent.change(within(form).getByLabelText("Input price (USD per million tokens)"), { target: { value: "3" } });
      fireEvent.click(within(form).getByRole("button", { name: "Save" }));
      await wait(() => expect(within(view.container.querySelector<HTMLElement>("[data-row='acme/swift']")!).getByText("Patched")).toBeTruthy());
      fireEvent.click(within(view.container.querySelector<HTMLElement>("[data-row='acme/swift']")!).getByRole("button", { name: "Reset Acme Swift" }));
      await wait(() => expect(view.container.querySelector("[data-row='acme/swift']")!.getAttribute("data-origin")).toBe("shipped"));
    });

    test("Save is off while the local check fails, and a key-looking credential is refused in place", async () => {
      const view = open("#/settings?tab=models&view=providers");
      fireEvent.click(within(await row(view, "local")).getByRole("button", { name: "Edit local" }));
      const form = await formOf(view, "Edit local");
      fireEvent.change(within(form).getByLabelText("Credential reference"), { target: { value: "sk-ant-1234567890" } });
      expect(within(form).getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
      expect(within(form).getByLabelText("Problems with the form").textContent).toContain("looks like a key");
    });

    test("the Providers view tests a connection and lists the provider's links", async () => {
      const view = open("#/settings?tab=models&view=providers");
      const cloud = await row(view, "demo-cloud");
      expect(cloud.textContent).toContain("eu-west-1");
      expect(within(cloud).getByLabelText("Provider models of demo-cloud").textContent).toContain("acme.swift-v1");
      fireEvent.click(within(cloud).getByRole("button", { name: "Test connection" }));
      const checks = await wait(() => within(cloud).getByLabelText("Checks"));
      expect(checks.textContent).toContain("Passed: reachable");
    });

    test("the Provider models view shows what is inherited next to the override, and Reset to inherited empties the override", async () => {
      const view = open("#/settings?tab=models&view=provider_models");
      fireEvent.click(within(await row(view, "demo-cloud:acme.swift-v1")).getByRole("button", { name: /^Edit / }));
      const form = await formOf(view, /^Edit /);
      const price = form.querySelector<HTMLElement>("[data-field='pricing.prompt']")!;
      expect(price.getAttribute("data-overridden")).toBe("true");
      expect(within(price).getByLabelText("Input price (USD per million tokens)")).toHaveProperty("value", "0.8");
      const wide = form.querySelector<HTMLElement>("[data-field='context_length']")!;
      expect(wide.querySelector("[data-slot=inherited]")!.textContent).toContain("200000");
      expect(wide.querySelector("[data-slot=inherited]")!.textContent).toContain("the model");
      fireEvent.click(within(price).getByRole("button", { name: "Reset Input price (USD per million tokens) to inherited" }));
      expect(within(price).getByLabelText("Input price (USD per million tokens)")).toHaveProperty("value", "");
    });

    test("serving a model from a provider opens a provider model with the model preset", async () => {
      const view = open(MODELS);
      fireEvent.click(within(await row(view, "acme/deep")).getByRole("button", { name: "Serve Acme Deep from a provider" }));
      await wait(() => expect(window.location.hash).toBe("#/settings?tab=models&view=provider_models"));
      const form = await formOf(view, "Add provider model");
      expect(within(form).getByLabelText("Model")).toHaveProperty("value", "acme/deep");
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
}
