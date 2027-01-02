import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { Dialog, DialogContent, DialogTitle } from "@agent-harness/app/components/ui/dialog";
import { FAVORITES_KEY, FILTER_KEY, chipKey } from "@agent-harness/app/features/chat/Models";
import { FIELD_STORAGE_KEY, ModelPicker } from "@agent-harness/app/features/models/ModelPicker";
import { ModelText } from "@agent-harness/app/features/models/AiIcon";
import { PickOne } from "@agent-harness/app/features/settings/ExecutorChain";
import type { ModelPickerProps } from "@agent-harness/app/features/models/ModelPicker";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const SONNET = "bedrock-eu:eu.anthropic.claude-sonnet-5-5";
const HAIKU = "bedrock-eu:eu.anthropic.claude-haiku-5-5";
const OPUS = "bedrock-eu:eu.anthropic.claude-opus-5-5";
const FABLE = "bedrock-eu:eu.anthropic.claude-fable-5-2";

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const WIRE_SONNET = {
  address: "bedrock-eu:eu.anthropic.claude-sonnet-5-5",
  key: "sonnet55",
  providerId: "bedrock-eu",
  modelId: "eu.anthropic.claude-sonnet-5-5",
  name: "Claude Sonnet 5.5",
  lab: { id: "anthropic", name: "Anthropic" },
  labModel: { id: "anthropic/claude-sonnet-5-5", name: "Claude Sonnet 5.5", description: null, expiresOn: null, knowledgeCutoff: null, tokenizer: "Claude", instructType: null, isModerated: null },
  capabilities: {
    input: {
      modalities: ["text", "image", "file"],
      limits: {},
      maxTokens: 1000000,
      inputsPerCall: 1,
      mixedInputs: false,
      parameters: ["max_tokens", "stop", "tools", "tool_choice", "reasoning"],
      reasoning: { mandatory: true, defaultEnabled: false, supportedEfforts: ["max", "xhigh", "high", "medium", "low"], supportsMaxTokens: false },
      cachePoints: true,
      cacheAfterToolResults: true,
      reasoningReplay: true,
      purposes: false,
    },
    output: { modalities: ["text"], maxTokens: 128000, streaming: true, dimensions: [], normalize: false },
  },
  pricing: null,
  discount: null,
  enabled: true,
  deprecated: false,
};

const withOfferings = (items: readonly unknown[]): Connection => {
  const connection = demoConnection();
  const client = new Proxy(connection.client, { get: (target, key) => (key === "models" ? { ...target.models, list: async () => ({ items }) } : Reflect.get(target, key)) });
  return { ...connection, client };
};

async function openSelector(labels: Record<string, string> = { model: SONNET, reasoning: "high" }, connection: Connection = demoConnection()) {
  const { session } = await connection.client.sessions.create({ labels });
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={connection} />);
  const trigger = await waitFor(() => view.getByRole("button", { name: "Choose model" }));
  await waitFor(() => expect(trigger.textContent).not.toBe(""));
  fireEvent.click(trigger);
  const body = within(document.body);
  await waitFor(() => body.getByLabelText("Search models"));
  const labelsNow = async () => (await connection.client.sessions.get({ sessionId: session.id })).session.labels;
  return { view, trigger, body, labelsNow };
}

type Body = ReturnType<typeof within>;
const chips = (body: Body): HTMLElement[] => within(body.getByRole("group", { name: "Filter models" })).getAllByRole("button");
const chip = (body: Body, name: string): HTMLElement => within(body.getByRole("group", { name: "Filter models" })).getByRole("button", { name });
const headings = (): string[] => [...document.body.querySelectorAll("[data-slot=popover-content] h3")].map((heading) => heading.textContent ?? "");
const names = (body: Body): string[] => within(body.getByRole("group", { name: "Models" })).getAllByRole("listitem").map((row) => row.querySelector("[data-row] .truncate")!.textContent ?? "");
const modelRow = (body: Body, name: string): HTMLElement => {
  const rows = body.getAllByRole("button").filter(row => row.hasAttribute("data-row") && row.querySelector(".truncate")?.textContent === name);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const slider = (body: Body): HTMLInputElement =>
  body.getByLabelText("Reasoning level") as HTMLInputElement;
const steps = (body: Body): string[] => [...body.getByRole("region", { name: "Reasoning" }).querySelectorAll("[aria-hidden] > span")].map((step) => step.textContent ?? "");
const level = (body: Body): string | null => slider(body).getAttribute("aria-valuetext");

export function modelSelectorTests(): void {
  beforeEach(() => {
    window.location.hash = "";
    globalThis.localStorage.removeItem(FAVORITES_KEY);
    globalThis.localStorage.removeItem(FILTER_KEY);
    globalThis.localStorage.removeItem(chipKey(FIELD_STORAGE_KEY));
  });
  afterEach(() => cleanup());

  describe("model selector", () => {
    test("the trigger reads the model's short name and its reasoning level", async () => {
      const { trigger } = await openSelector({ model: SONNET, reasoning: "xhigh" });
      expect(trigger.textContent).toBe("Sonnet 5.5xHigh");
    });

    test("with no model the trigger names the model that will run, never \"Default model\"", async () => {
      const { trigger } = await openSelector({});
      expect(trigger.textContent).not.toContain("Default model");
      expect((trigger.textContent ?? "").trim().length).toBeGreaterThan(0);
    });

    test("identical display names expose distinct addresses and retain selected Low on reopen", async () => {
      const direct = "deepseek:deepseek-flash";
      const routed = "openrouter:deepseek/deepseek-v4.1-flash";
      const offerings = [direct, routed].map(address => ({
        ...WIRE_SONNET, address, providerId: address.split(":")[0], name: "Shared model name",
      }));
      const { trigger, body, labelsNow } = await openSelector({ model: direct, reasoning: "high" }, withOfferings(offerings));
      for (const address of [direct, routed]) {
        expect(body.getByRole("button", { name: address, description: address })).toBeTruthy();
      }
      fireEvent.click(body.getByRole("button", { name: routed, description: routed }));
      fireEvent.keyDown(slider(body), { key: "Home" });
      await waitFor(async () => expect(await labelsNow()).toEqual({ model: routed, reasoning: "low" }));
      fireEvent.keyDown(body.getByLabelText("Search models"), { key: "Escape" });
      await waitUntilGone(() => body.queryByLabelText("Search models"));
      expect(body.getByRole("button", { name: "Choose model", description: routed + " Low" })).toBe(trigger);
      fireEvent.click(trigger);
      await waitFor(() => expect(level(body)).toBe("Low"));
      expect(body.getByRole("button", { name: routed, description: routed }).getAttribute("aria-pressed")).toBe("true");
      expect(body.getByRole("button", { name: direct, description: direct }).getAttribute("aria-pressed")).toBe("false");
    });

    test("it opens on All with the search focused and the first four rows numbered", async () => {
      const { body } = await openSelector();
      await waitFor(() => expect(document.activeElement).toBe(body.getByLabelText("Search models")));
      expect(names(body).slice(0, 4)).toEqual(["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Fable 5.2", "Claude Haiku 5.5"]);
      expect(body.getAllByText(/^Ctrl\+[1-4]$/).map((key) => key.textContent)).toEqual(["Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4"]);
      expect(modelRow(body, "Claude Sonnet 5.5").getAttribute("aria-current")).toBe("true");
    });

    test("speech-only models stay out of the composer even when saved on the session", async () => {
      const address = "local:dictation";
      const capabilities = (modalities: string[]) => ({ input: { modalities }, output: { modalities: ["text"] } });
      const connection = withOfferings([
        WIRE_SONNET,
        { ...WIRE_SONNET, address, name: "Dictation only", capabilities: capabilities(["audio"]) },
        { ...WIRE_SONNET, address: "demo:speech", name: "Speech only", capabilities: { input: { modalities: ["text"] }, output: { modalities: ["audio"] } } },
        { ...WIRE_SONNET, address: "demo:audio-chat", name: "Audio and text chat", capabilities: capabilities(["audio", "text"]) },
      ]);
      const { body, trigger, labelsNow } = await openSelector({ model: address }, connection);
      const rows = within(await waitFor(() => body.getByRole("group", { name: "Models" })));
      expect(rows.getByText("Audio and text chat")).toBeDefined();
      expect(rows.getByText("Claude Sonnet 5.5")).toBeDefined();
      expect(rows.queryByText("Dictation only")).toBeNull();
      expect(rows.queryByText("Speech only")).toBeNull();
      expect(trigger.textContent).toBe("Choose a model");
      expect(body.queryByText("not offered")).toBeNull();
      expect((await labelsNow()).model).toBe(address);
    });

    test("the vertical provider rail on the left lists Favorites, All, then the makers (icon-only, fullest first) beside the model list", async () => {
      const { body } = await openSelector();
      const rail = document.body.querySelector<HTMLElement>("[data-slot=provider-rail]");
      expect(rail).not.toBeNull();
      const group = body.getByRole("group", { name: "Filter models" });
      expect(group.getAttribute("data-orientation")).toBe("vertical");
      expect(chips(body).map((one) => one.getAttribute("aria-label"))).toEqual(["Favorites", "All", "bedrock-eu", "demo", "northwind", "Qwen", "xAI", "Z.ai", "DeepSeek", "moonshot"]);
      expect(chips(body).every((one) => one.textContent === "")).toBe(true);
      expect(chip(body, "All").getAttribute("aria-pressed")).toBe("true");
      expect(chips(body).filter((one) => one.getAttribute("aria-pressed") === "true")).toHaveLength(1);
      const harness = body.getByRole("region", { name: "Harness" });
      const models = body.getByRole("group", { name: "Models" });
      const reasoning = body.getByRole("region", { name: "Reasoning" });
      expect(harness.compareDocumentPosition(rail!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(rail!.compareDocumentPosition(models) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(models.compareDocumentPosition(reasoning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test("All lists every maker under a heading with its model count", async () => {
      const { body } = await openSelector();
      expect(headings()).toEqual(["bedrock-eu5", "demo2", "northwind2", "Qwen2", "xAI2", "Z.ai2", "DeepSeek1", "moonshot1"]);
      expect(names(body)).toHaveLength(17);
    });

    test("a maker chip lists its own models, without a heading, and is remembered", async () => {
      const { body } = await openSelector();
      fireEvent.click(chip(body, "northwind"));
      expect(names(body)).toEqual(["Atlas 5", "Atlas Mini"]);
      expect(headings()).toEqual([]);
      expect(chip(body, "northwind").getAttribute("aria-pressed")).toBe("true");
      expect(chip(body, "All").getAttribute("aria-pressed")).toBe("false");
      expect(globalThis.localStorage.getItem(FILTER_KEY)).toBe("provider:northwind");
    });

    test("pressing the chip that is pressed keeps it", async () => {
      const { body } = await openSelector();
      fireEvent.click(chip(body, "All"));
      expect(chip(body, "All").getAttribute("aria-pressed")).toBe("true");
    });

    test("the last chip is the one the selector opens on", async () => {
      globalThis.localStorage.setItem(FILTER_KEY, "provider:northwind");
      const { body } = await openSelector();
      expect(chip(body, "northwind").getAttribute("aria-pressed")).toBe("true");
      expect(names(body)).toEqual(["Atlas 5", "Atlas Mini"]);
    });

    test("with favourites and nothing stored it opens on Favorites", async () => {
      globalThis.localStorage.setItem(FAVORITES_KEY, JSON.stringify([HAIKU]));
      const { body } = await openSelector();
      expect(chip(body, "Favorites").getAttribute("aria-pressed")).toBe("true");
      expect(names(body)).toEqual(["Claude Haiku 5.5"]);
    });

    test("the search filters within the chip", async () => {
      const { body } = await openSelector();
      fireEvent.change(body.getByLabelText("Search models"), { target: { value: "atlas" } });
      await waitFor(() => expect(names(body)).toEqual(["Atlas 5", "Atlas Mini"]));
      fireEvent.click(chip(body, "bedrock-eu"));
      await waitFor(() => body.getByText("No model matches."));
    });

    test("the search finds nothing: it says so", async () => {
      const { body } = await openSelector();
      fireEvent.change(body.getByLabelText("Search models"), { target: { value: "zzz" } });
      await waitFor(() => body.getByText("No model matches."));
    });

    test("rail icons show a tooltip on the left with the provider name", async () => {
      const { body } = await openSelector();
      const provider = chip(body, "northwind");
      fireEvent.pointerEnter(provider);
      fireEvent.mouseEnter(provider);
      fireEvent.focus(provider);
      const tip = await waitFor(() => {
        const popup = [...document.body.querySelectorAll<HTMLElement>("[data-slot=tooltip-content]")].find((node) => node.textContent === "northwind");
        if (popup === undefined) throw new Error("tooltip not open");
        return popup;
      });
      expect(tip.getAttribute("data-side")).toBe("left");
    });

    test("Up and Down move along the provider rail, and Arrow Right enters the model list", async () => {
      const { body } = await openSelector();
      const first = chip(body, "Favorites");
      first.focus();
      fireEvent.keyDown(first, { key: "ArrowDown" });
      await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("All"));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("bedrock-eu"));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
      expect(document.activeElement?.textContent).toContain("Claude Opus 5.5");
    });

    test.each([
      ["a model with levels: the ones it honours", SONNET, ["Low", "Medium", "High", "xHigh"]],
      ["a model that can stop reasoning also offers Off", HAIKU, ["Off", "Low", "Medium", "High", "xHigh"]],
    ])("the slider of %s", async (_label, address, expected) => {
      const { body } = await openSelector({ model: address, reasoning: "low" });
      expect(steps(body)).toEqual(expected);
      expect(slider(body).disabled).toBe(false);
      expect(slider(body).getAttribute("max")).toBe(String(expected.length - 1));
    });

    test("a model with no reasoning control: the slider is disabled and says why", async () => {
      const { body } = await openSelector({ model: "northwind:atlas-mini" });
      expect(slider(body).disabled).toBe(true);
      expect(steps(body)).toEqual([]);
      expect(body.getByText("This model does not let you choose a reasoning level.")).toBeTruthy();
    });

    test("the slider is on the chosen level, speaks its name, and the region names the model", async () => {
      const { body } = await openSelector({ model: SONNET, reasoning: "xhigh" });
      expect(level(body)).toBe("xHigh");
      const region = within(body.getByRole("region", { name: "Reasoning" }));
      expect(region.getAllByText("xHigh")).toHaveLength(2);
      expect(region.getByText("Sonnet 5.5")).toBeTruthy();
    });

    test("the arrows move the level one step, Home and End go to its ends, and each writes the reasoning label", async () => {
      const { body, labelsNow, trigger } = await openSelector({ model: SONNET, reasoning: "high", team: "x" });
      fireEvent.keyDown(slider(body), { key: "ArrowRight" });
      await waitFor(async () => expect(await labelsNow()).toEqual({ model: SONNET, reasoning: "xhigh", team: "x" }));
      await waitFor(() => expect(level(body)).toBe("xHigh"));
      fireEvent.keyDown(slider(body), { key: "ArrowLeft" });
      await waitFor(() => expect(level(body)).toBe("High"));
      fireEvent.keyDown(slider(body), { key: "End" });
      await waitFor(async () => expect((await labelsNow())["reasoning"]).toBe("xhigh"));
      await waitFor(() => expect(trigger.textContent).toContain("xHigh"));
      fireEvent.keyDown(slider(body), { key: "Home" });
      await waitFor(async () => expect((await labelsNow())["reasoning"]).toBe("low"));
    });

    test("an offering as the real engine sends it (the catalogue's reasoning in its capabilities) offers its levels", async () => {
      const { body } = await openSelector({ model: WIRE_SONNET.address, reasoning: "medium" }, withOfferings([WIRE_SONNET]));
      expect(steps(body)).toEqual(["Low", "Medium", "High", "xHigh"]);
      expect(level(body)).toBe("Medium");
    });

    test.each([
      ["sets that were not encoded ({})", { ...WIRE_SONNET.capabilities.input.reasoning, supportedEfforts: {} }],
      ["no reasoning at all", undefined],
    ])("%s: the levels are unknown, not absent", async (_label, reasoning) => {
      const input = { ...WIRE_SONNET.capabilities.input, reasoning };
      const offering = { ...WIRE_SONNET, capabilities: { ...WIRE_SONNET.capabilities, input } };
      const { body, labelsNow } = await openSelector({ model: offering.address }, withOfferings([offering]));
      expect(slider(body).disabled).toBe(true);
      expect(body.getByText("Reasoning levels unknown.")).toBeTruthy();
      expect(body.queryByText("This model does not let you choose a reasoning level.")).toBeNull();
      expect(body.queryByRole("button", { name: "Default model" })).toBeNull();
    });

    test("choosing a model keeps the level it honours", async () => {
      const { body, labelsNow } = await openSelector({ model: SONNET, reasoning: "high" });
      fireEvent.click(modelRow(body, "Claude Opus 5.5"));
      await waitFor(async () => expect(await labelsNow()).toEqual({ model: OPUS, reasoning: "high" }));
    });

    test("two quick picks: the button keeps showing the last one while the first settles, and the last choice is what the session ends with", async () => {
      const connection = demoConnection();
      const gates: (() => void)[] = [];
      const update = connection.client.sessions.update.bind(connection.client.sessions);
      const client = new Proxy(connection.client, {
        get: (target, key) =>
          key === "sessions" ? { ...target.sessions, update: (params: Parameters<typeof update>[0]) => new Promise((resolve, reject) => gates.push(() => update(params).then(resolve, reject))) } : Reflect.get(target, key),
      });
      const { body, trigger, labelsNow } = await openSelector({ model: SONNET, reasoning: "high" }, { ...connection, client });
      fireEvent.click(modelRow(body, "Claude Opus 5.5"));
      fireEvent.click(modelRow(body, "Claude Haiku 5.5"));
      expect(trigger.textContent).toContain("Haiku");
      await waitFor(() => expect(gates.length).toBeGreaterThan(0));
      gates[0]!();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(trigger.textContent).toContain("Haiku");
      await waitFor(() => expect(gates.length).toBe(2));
      gates[1]!();
      await waitFor(async () => expect((await labelsNow())["model"]).toBe(HAIKU));
      await waitFor(() => expect(trigger.textContent).toContain("Haiku"));
    });

    test("choosing a model that does not honour the level takes its own default", async () => {
      const { body, labelsNow } = await openSelector({ model: SONNET, reasoning: "xhigh" });
      fireEvent.click(modelRow(body, "Claude Haiku 5.5"));
      await waitFor(async () => expect(await labelsNow()).toEqual({ model: HAIKU, reasoning: "xhigh" }));
    });

    test("choosing a model with no levels drops the reasoning label", async () => {
      const { body, labelsNow } = await openSelector({ model: SONNET, reasoning: "high" });
      fireEvent.click(chip(body, "northwind"));
      fireEvent.click(modelRow(body, "Atlas Mini"));
      await waitFor(async () => expect(await labelsNow()).toEqual({ model: "northwind:atlas-mini" }));
    });

    test.each([
      ["All", "All", SONNET],
      ["a maker chip", "northwind", "northwind:atlas-mini"],
    ])("Ctrl+2 chooses the second visible row under %s", async (_label, name, expected) => {
      const { body, labelsNow } = await openSelector({ model: HAIKU });
      fireEvent.click(chip(body, name));
      fireEvent.keyDown(body.getByLabelText("Search models"), { key: "2", ctrlKey: true });
      await waitFor(async () => expect((await labelsNow())["model"]).toBe(expected));
    });

    test("a star adds a favourite, kept in the browser, and the star again removes it", async () => {
      const { body } = await openSelector();
      fireEvent.click(body.getByRole("button", { name: "Add to favorites: Claude Fable 5.2" }));
      expect(JSON.parse(globalThis.localStorage.getItem(FAVORITES_KEY)!)).toEqual([FABLE]);
      fireEvent.click(chip(body, "Favorites"));
      expect(names(body)).toEqual(["Claude Fable 5.2"]);
      expect(headings()).toEqual(["bedrock-eu1"]);
      fireEvent.click(body.getByRole("button", { name: "Remove from favorites: Claude Fable 5.2" }));
      expect(JSON.parse(globalThis.localStorage.getItem(FAVORITES_KEY)!)).toEqual([]);
      await waitFor(() => body.getByText("Star a model to find it here."));
    });

    test("Favorites with none says how to add one", async () => {
      const { body } = await openSelector();
      fireEvent.click(chip(body, "Favorites"));
      body.getByText("Star a model to find it here.");
    });

    test("the favourites of an earlier visit are listed grouped by maker", async () => {
      globalThis.localStorage.setItem(FAVORITES_KEY, JSON.stringify([HAIKU, "northwind:atlas-5", OPUS]));
      const { body } = await openSelector();
      fireEvent.click(chip(body, "Favorites"));
      expect(names(body)).toEqual(["Claude Haiku 5.5", "Claude Opus 5.5", "Atlas 5"]);
      expect(headings()).toEqual(["bedrock-eu2", "northwind1"]);
    });

    test("the star shows a tooltip naming what it does", async () => {
      const { body } = await openSelector();
      const star = body.getByRole("button", { name: "Add to favorites: Claude Opus 5.5" });
      fireEvent.pointerEnter(star);
      fireEvent.mouseEnter(star);
      fireEvent.focus(star);
      await waitFor(() => body.getByText("Add to favorites"));
    });

    test("the arrows walk the rows, Enter in the search chooses the first, and Escape closes with focus back on the trigger", async () => {
      const { body, trigger, labelsNow } = await openSelector({ model: HAIKU });
      const search = body.getByLabelText("Search models");
      fireEvent.keyDown(search, { key: "ArrowDown" });
      expect(document.activeElement).toBe(modelRow(body, "Claude Opus 5.5"));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(modelRow(body, "Claude Sonnet 5.5"));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
      fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
      expect(document.activeElement).toBe(search);
      fireEvent.keyDown(search, { key: "Enter" });
      await waitFor(async () => expect((await labelsNow())["model"]).toBe(OPUS));
      fireEvent.keyDown(search, { key: "Escape" });
      await waitUntilGone(() => document.body.querySelector("[data-slot=popover-content]"));
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    });

    test("the open selector has no accessibility violation", async () => {
      await openSelector();
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });
  });

  describe("model picker field", () => {
    function Host({ initial, changes, ...rest }: { initial: string; changes: string[] } & Partial<ModelPickerProps>) {
      const [value, setValue] = useState(initial);
      return (
        <Dialog open>
          <DialogContent>
            <DialogTitle>Form</DialogTitle>
            <ModelPicker {...rest} value={value} emptyLabel={rest.emptyLabel ?? "The session's model"} onChange={(address) => { changes.push(address); setValue(address); }} />
          </DialogContent>
        </Dialog>
      );
    }
    const mount = (props: { initial: string; changes?: string[] } & Partial<ModelPickerProps>) => {
      const connection = demoConnection();
      const changes = props.changes ?? [];
      render(
        <ClientProvider value={{ client: connection.client, mode: "demo", label: "t" }}>
          <QueryClientProvider client={createQueryClient()}>
            <Host {...props} changes={changes} />
          </QueryClientProvider>
        </ClientProvider>,
      );
      return { body: within(document.body), changes };
    };
    const open = async (props: Parameters<typeof mount>[0]) => {
      const mounted = mount(props);
      const trigger = await waitFor(() => mounted.body.getByRole("button", { name: props.ariaLabel ?? "Choose model" }));
      await waitFor(() => expect(trigger.textContent).not.toBe(""));
      fireEvent.click(trigger);
      await waitFor(() => mounted.body.getByLabelText("Search models"));
      return { ...mounted, trigger };
    };

    test("the list is inline in the dialog (no popover), focused, and Escape closes the list only", async () => {
      const { body, trigger } = await open({ initial: SONNET });
      expect(document.body.querySelector("[data-slot=popover-content]")).toBeNull();
      expect(document.querySelector("[data-slot=dialog-content] [data-slot=inline-picker]")).not.toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(body.getByLabelText("Search models")));
      fireEvent.keyDown(body.getByLabelText("Search models"), { key: "Escape" });
      await waitUntilGone(() => document.querySelector("[data-slot=inline-picker]"));
      expect(document.querySelector("[data-slot=dialog-content]")).not.toBeNull();
      expect(document.activeElement).toBe(trigger);
    });

    test("a pick answers its address and closes the list", async () => {
      const { body, changes } = await open({ initial: "" });
      fireEvent.click(body.getByRole("button", { name: HAIKU }));
      expect(changes).toEqual([HAIKU]);
      await waitUntilGone(() => document.querySelector("[data-slot=inline-picker]"));
    });

    test.each([
      ["field rows add the muted address", "field" as const, true],
      ["popover rows show the name only", "popover" as const, false],
    ])("%s", async (_label, variant, withAddress) => {
      const { body } = await open({ initial: "", variant });
      await waitFor(() => body.getAllByRole("button", { name: HAIKU }));
      const address = body.getByText(HAIKU);
      expect(address.hidden).toBe(!withAddress);
      expect(body.getByRole("button", { name: HAIKU, description: HAIKU })).toBeTruthy();
    });

    test.each([
      ["empty value reads the empty label", "", "The session's model"],
      ["an offered address reads the human name", SONNET, "Claude Sonnet 5.5"],
    ])("the trigger: %s", async (_label, initial, text) => {
      const { trigger } = await open({ initial });
      expect(trigger.textContent).toContain(text);
    });

    test("an address no offering has stays as the value, with a not-offered hint, and is savable", async () => {
      const { trigger, changes } = await open({ initial: "gone:model-x" });
      expect(trigger.textContent).toContain("gone:model-x");
      expect(trigger.textContent).toContain("not offered");
      fireEvent.click(document.querySelector("[data-unknown]")!);
      expect(changes).toEqual(["gone:model-x"]);
      expect(trigger.textContent).toContain("gone:model-x");
    });

    test.each([
      ["without the prop", undefined, false],
      ["with the prop", { value: "", onChange: () => undefined }, true],
    ])("the reasoning footer is absent %s", async (_label, reasoning, shown) => {
      const { body } = await open({ initial: SONNET, ...(reasoning === undefined ? {} : { reasoning }) });
      expect(body.queryByRole("region", { name: "Reasoning" }) !== null).toBe(shown);
    });

    test("the chip is kept per storageKey while favourites stay shared", async () => {
      const first = await open({ initial: "" });
      fireEvent.click(within(first.body.getByRole("group", { name: "Filter models" })).getByRole("button", { name: "northwind" }));
      fireEvent.click(first.body.getAllByRole("button", { name: /Add to favorites/ })[0]!);
      expect(globalThis.localStorage.getItem(chipKey(FIELD_STORAGE_KEY))).toBe("provider:northwind");
      expect(globalThis.localStorage.getItem(FILTER_KEY)).toBeNull();
      expect(JSON.parse(globalThis.localStorage.getItem(FAVORITES_KEY) ?? "[]")).toHaveLength(1);
    });

    const markOf = (scope: Element | null): string | null => {
      const mark = scope?.querySelector("[data-ai-mark]") ?? null;
      return mark === null ? null : (mark.querySelector("img")?.getAttribute("data-ai-icon") ?? "");
    };

    test.each([
      ["a Claude row shows the lab icon, not Amazon Bedrock", "Claude Haiku 5.5", "anthropic"],
      ["a row of an unknown lab keeps the neutral letter", "Atlas 5", ""],
    ])("%s", async (_label, name, key) => {
      const { body } = await open({ initial: "" });
      const row = await waitFor(() => modelRow(body, name));
      expect(markOf(row)).toBe(key);
    });

    test.each([
      ["a provider heading shows the provider icon", "bedrock-eu", "amazon-bedrock"],
      ["an unknown provider heading keeps the letter", "northwind", ""],
    ])("%s", async (_label, group, key) => {
      const { body } = await open({ initial: "" });
      const heading = await waitFor(() => body.getByRole("region", { name: group }).querySelector("h3"));
      expect(markOf(heading)).toBe(key);
    });
  });

  describe("model icons outside the picker", () => {
    const iconKey = (container: HTMLElement): string | null => container.querySelector("img[data-ai-icon]")?.getAttribute("data-ai-icon") ?? null;

    test.each([
      ["a provider model shows its maker", "bedrock-eu:eu.anthropic.claude-haiku-5-5", "anthropic"],
      ["an OpenRouter id shows its lab", "openrouter:openai/gpt-6", "openai"],
      ["an unknown address shows no icon but still its text", "demo:careful", null],
    ])("a model address as text: %s", (_label, address, key) => {
      const { container } = render(<ModelText address={address} />);
      expect(iconKey(container)).toBe(key);
      expect(container.textContent).toBe(address);
    });

    test("no address shows the empty text and no mark", () => {
      const { container } = render(<ModelText address={null} empty="none" />);
      expect(container.textContent).toBe("none");
      expect(container.querySelector("[data-ai-mark]")).toBeNull();
    });

    test("a select choice with an icon shows it in the closed trigger", async () => {
      const choices = [{ value: "bedrock-eu:eu.anthropic.claude-haiku-5-5", label: "Haiku", icon: { modelId: "bedrock-eu:eu.anthropic.claude-haiku-5-5", scope: "lab" as const } }, { value: "none", label: "Plain" }];
      const { container } = render(<PickOne label="Model" value={choices[0]!.value} choices={choices} onChange={() => undefined} />);
      await waitFor(() => expect(iconKey(container)).toBe("anthropic"));
      expect(container.textContent).toContain("Haiku");
    });
  });
}
