import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";
import axe from "axe-core";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import {
  DEFAULT_NEW_SESSION_MODEL_PREFS,
  initialNewSessionDraft,
  parseNewSessionModelPrefs,
  readNewSessionModelPrefs,
  rememberComposerChoice,
  rememberComposerHarness,
  setNewSessionModelPrefs,
} from "@agent-harness/app/features/chat/NewSessionModelPrefs";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";




releaseDom();
setDefaultTimeout(30_000);

beforeAll(async () => {
  await Promise.all([
    import("@agent-harness/app/screens/chat/ChatScreen"),
    import("@agent-harness/app/screens/sessions/NewSessionScreen"),
    import("@agent-harness/app/screens/settings/SettingsScreen"),
    import("@agent-harness/app/features/layout/DockviewView"),
  ]);
}, 60_000);

const demoConnection = (): Connection & { readonly demo: ReturnType<typeof createDemoBackend> } => {
  const demo = createDemoBackend({ validate: true });
  return { demo, mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
});

afterEach(() => {
  cleanup();
  resetPluginState();
  resetLayouts();
});

describe("NewSessionModelPrefs", () => {
  test.each([
    ["null", null],
    ["primitive", "oops"],
    ["array", [1, 2]],
  ])("parseNewSessionModelPrefs(%s) returns defaults", (_name, raw) => {
    expect(parseNewSessionModelPrefs(raw)).toEqual(DEFAULT_NEW_SESSION_MODEL_PREFS);
  });

  test("when useDefaultModel is false, initialNewSessionDraft returns the last remembered harness, model and reasoning", () => {
    rememberComposerHarness("claude_code");
    rememberComposerChoice({ model: "sonnet", reasoning: "high" });
    expect(readNewSessionModelPrefs()).toEqual({
      useDefaultModel: false,
      defaultModel: "",
      lastHarness: "claude_code",
      lastModel: "sonnet",
      lastReasoning: "high",
    });
    expect(initialNewSessionDraft()).toEqual({
      choice: { model: "sonnet", reasoning: "high" },
      harness: "claude_code",
    });
  });

  test("when useDefaultModel is true, initialNewSessionDraft uses defaultModel and resets harness to inherit", () => {
    rememberComposerHarness("claude_code", { model: "sonnet", reasoning: "high" });
    setNewSessionModelPrefs({ useDefaultModel: true, defaultModel: "demo:careful" });
    expect(initialNewSessionDraft()).toEqual({
      choice: { model: "demo:careful", reasoning: "" },
      harness: "",
    });
  });

  test("when useDefaultModel is true with no explicit defaultModel, initialNewSessionDraft returns empty choice", () => {
    rememberComposerChoice({ model: "demo:careful", reasoning: "xhigh" });
    setNewSessionModelPrefs({ useDefaultModel: true, defaultModel: "" });
    expect(initialNewSessionDraft()).toEqual({
      choice: { model: "", reasoning: "" },
      harness: "",
    });
  });
});

describe("new session model persistence and Settings > Sessions UI", () => {
  test("choosing a model and reasoning in a chat is remembered when opening a new session", async () => {
    const connection = demoConnection();
    const { session } = await connection.client.sessions.create({ title: "First chat" });
    window.location.hash = `#/sessions/${session.id}`;
    const view = render(<App connection={connection} />);

    const modelTrigger = await waitFor(() => view.getByRole("button", { name: "Choose model" }));
    await waitFor(() => expect(modelTrigger.textContent).not.toBe(""));
    fireEvent.click(modelTrigger);
    const body = within(document.body);
    await waitFor(() => body.getByLabelText("Search models"));
    fireEvent.click(await waitFor(() => body.getByRole("button", { name: /^Demo Careful/ })));
    fireEvent.keyDown(body.getByLabelText("Reasoning level"), { key: "End" });
    await waitFor(async () => expect((await connection.client.sessions.get({ sessionId: session.id })).session.labels).toEqual({ model: "demo:careful", reasoning: "xhigh" }));

    cleanup();
    window.location.hash = "#/sessions";
    const landing = render(<App connection={connection} />);
    const landingTrigger = await waitFor(() => landing.getByRole("button", { name: "Choose model" }));
    await waitFor(() => expect(landingTrigger.textContent).toContain("Demo Careful"));
    expect(landingTrigger.textContent).toContain("xHigh");

    fireEvent.change(landing.getByLabelText("Message"), { target: { value: "second chat" } });
    fireEvent.click(landing.getByLabelText("Send"));
    await waitFor(async () => expect((await connection.client.sessions.list({})).items).toHaveLength(2));
    const created = (await connection.client.sessions.list({})).items.find((item) => item.id !== session.id)!;
    expect(created.labels).toEqual({ model: "demo:careful", reasoning: "xhigh" });
  });

  test("choosing a harness, model and reasoning on the new-session composer remembers them for the next new session", async () => {
    const connection = demoConnection();
    await connection.client.harnesses.signIn({ harnessId: "codex" });
    spyOn(connection.client.harnesses, "models").mockResolvedValue({
      harnesses: [{
        harnessId: "codex",
        state: "ready",
        source: "app_server",
        probeId: 2,
        models: [
          { id: "codex-pro", name: "Codex Pro", isDefault: true, reasoning: { supportedEfforts: ["low", "medium", "high"], defaultEffort: "medium" } },
        ],
      }],
    });

    window.location.hash = "#/sessions";
    const first = render(<App connection={connection} />);
    const firstTrigger = await waitFor(() => first.getByRole("button", { name: "Choose model" }));
    fireEvent.click(firstTrigger);
    const popover = (await waitFor(() => within(document.body).getByLabelText("Search models"))).closest("[data-slot=popover-content]") as HTMLElement;
    const harnessSection = within(popover).getByRole("region", { name: "Harness" });
    await waitFor(() => expect(harnessSection.querySelector('[data-chip="codex"]')?.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(harnessSection.querySelector<HTMLElement>('[data-chip="codex"]')!);
    await waitFor(() => expect(firstTrigger.textContent).toContain("Codex Pro"));
    fireEvent.keyDown(within(popover).getByLabelText("Reasoning level"), { key: "End" });
    await waitFor(() => expect(firstTrigger.textContent).toContain("High"));

    cleanup();
    window.location.hash = "#/sessions";
    const second = render(<App connection={connection} />);
    const secondTrigger = await waitFor(() => second.getByRole("button", { name: "Choose model" }));
    await waitFor(() => expect(secondTrigger.textContent).toContain("Codex Pro"));
    expect(secondTrigger.textContent).toContain("High");

    fireEvent.change(second.getByLabelText("Message"), { target: { value: "run on remembered harness" } });
    fireEvent.click(second.getByLabelText("Send"));
    await waitFor(async () => expect((await connection.client.sessions.list({})).items).toHaveLength(1));
    const [created] = (await connection.client.sessions.list({})).items;
    expect(created!.labels).toEqual({ model: "codex-pro", reasoning: "high" });
    await waitFor(async () => expect(((await connection.client.sessions.settings.get({ sessionId: created!.id })).settings.config as Record<string, unknown>).harness).toBe("codex"));
  });

  test("Settings > Sessions toggle activates the default model on new sessions, and deactivating restores the remembered selection", async () => {
    const connection = demoConnection();
    rememberComposerHarness("claude_code", { model: "opus", reasoning: "high" });

    window.location.hash = "#/settings?tab=types";
    const settings = render(<App connection={connection} />);
    const section = await waitFor(() => settings.getByRole("region", { name: "New sessions" }));
    const toggle = within(section).getByRole("switch", { name: "Use default model on new sessions" });
    const picker = within(section).getByRole("button", { name: "Default model on new session" }) as HTMLButtonElement;

    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(picker.disabled).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() => {
      const liveSection = settings.queryByRole("region", { name: "New sessions" });
      const liveToggle = liveSection === null ? null : within(liveSection).queryByRole("switch", { name: "Use default model on new sessions" });
      expect(toggle.getAttribute("aria-checked"), JSON.stringify({
        connected: toggle.isConnected,
        liveChecked: liveToggle?.getAttribute("aria-checked") ?? null,
        persistedUseDefaultModel: readNewSessionModelPrefs().useDefaultModel,
        location: window.location.href,
      })).toBe("true");
    });
    expect(picker.disabled).toBe(false);

    fireEvent.click(picker);
    const body = within(document.body);
    await waitFor(() => body.getByLabelText("Search models"));
    fireEvent.click(await waitFor(() => body.getByRole("button", { name: /^Demo Careful/ })));
    await waitFor(() => expect(picker.textContent).toContain("Demo Careful"));

    const axeResults = await axe.run(section, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
    expect(axeResults.violations).toEqual([]);

    cleanup();
    window.location.hash = "#/sessions";
    const withDefault = render(<App connection={connection} />);
    const defaultTrigger = await waitFor(() => withDefault.getByRole("button", { name: "Choose model" }));
    await waitFor(() => expect(defaultTrigger.textContent).toContain("Demo Careful"));

    cleanup();
    setNewSessionModelPrefs({ useDefaultModel: false });
    window.location.hash = "#/sessions";
    const restored = render(<App connection={connection} />);
    const restoredTrigger = await waitFor(() => restored.getByRole("button", { name: "Choose model" }));
    await waitFor(() => expect(restoredTrigger.textContent).toContain("Opus"));
  });
});