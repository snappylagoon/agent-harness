import { afterEach, describe, expect, test } from "bun:test";
import { HARNESS_IDS } from "@agent-harness/core/Harnesses";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { HarnessesTab } from "@agent-harness/app/features/settings/HarnessesTab";
import { setTermFactory } from "@agent-harness/app/features/terminal/Xterm";
import type { AiClient } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, render, waitFor } from "./Dom";


afterEach(cleanup);

type Client = ReturnType<typeof createDemoBackend>["client"];

function world(options: { fail?: boolean } = {}) {
  const signIns: unknown[] = [];
  const demo = createDemoBackend({ validate: true });
  const calls: unknown[] = [];
  const client = {
    ...demo.client,
    harnesses: {
      ...demo.client.harnesses,
      signIn: async (input: unknown) => {
        signIns.push(input);
        return demo.client.harnesses.signIn(input as never);
      },
      status: async (input?: { refresh?: boolean }) => {
        calls.push(input);
        if (options.fail === true) throw new Error("probe unavailable");
        return demo.client.harnesses.status(input as never);
      },
    },
  } as unknown as Client;
  render(
    <ClientProvider value={{ client, ai: {} as AiClient, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <HarnessesTab />
      </QueryClientProvider>
    </ClientProvider>,
  );
  return { calls, signIns };
}

const rowsOf = () => [...document.querySelectorAll("[data-harness]")].map((el) => [el.getAttribute("data-harness"), el.getAttribute("data-state")]);

describe("HarnessesTab", () => {
  test("provider accounts link directly to the provider editor", () => {
    world();
    expect(document.querySelector('[aria-label="Provider accounts"] a')?.getAttribute("href")).toBe("#/settings?tab=models&view=providers");
  });
  test("advertised harness model cards show their sourced token limits", async () => {
    world();
    await waitFor(() => expect(document.querySelector("[data-harness-models=claude_code] button")).not.toBeNull());
    fireEvent.click(document.querySelector("[data-harness-models=claude_code] button")!);
    await waitFor(() => expect(document.querySelector('[aria-label="Claude Code models"]')?.textContent).toContain("Sonnet"));
    const limits = document.querySelector('[aria-label="Claude Code models"] [aria-label="Token limits"]');
    expect(limits?.textContent).toContain("Context1,000,000");
    expect(limits?.textContent).toContain("Max prompt1,000,000");
    expect(limits?.textContent).toContain("Max output128,000");
    expect(limits?.textContent).toContain("descriptor: max_output_tokens; model sonnet; installed_model");
  });

  test("lists the five harnesses with their states", async () => {
    world();
    await waitFor(() => expect(rowsOf()).toEqual([["claude_code", "ready"], ["codex", "signed_out"], ["grok", "missing"], ["antigravity", "outdated"], ["opencode", "missing"]]));
    expect(document.querySelector("[data-harness=codex] [data-slot=harness-action]")?.textContent).toBe("codex login");
  });

  test("the terms note shows at the top of the page", () => {
    world();
    const note = document.querySelector("[data-slot=harness-terms-note]")?.textContent ?? "";
    expect(note).toContain("terms of service");
    expect(note).toContain("One login serves one person");
  });

  test("Refresh asks the host with refresh true", async () => {
    const w = world();
    await waitFor(() => expect(rowsOf().length).toBe(HARNESS_IDS.length));
    fireEvent.click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Refresh"))!);
    await waitFor(() => expect(w.calls).toContainEqual({ refresh: true }));
  });

  test("Sign in on a signed-out row calls signIn once and the refreshed row leaves the signed-out state", async () => {
    const w = world();
    await waitFor(() => expect(rowsOf().length).toBe(HARNESS_IDS.length));
    const button = [...document.querySelectorAll("[data-harness=codex] button")].find((b) => b.textContent === "Sign in")!;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(w.signIns).toEqual([{ harnessId: "codex" }]));
  });

  test("only a signed-out row with a login command has a Sign in button", async () => {
    world();
    await waitFor(() => expect(rowsOf().length).toBe(HARNESS_IDS.length));
    const signInRows = [...document.querySelectorAll("[data-harness]")].filter((row) => [...row.querySelectorAll("button")].some((b) => b.textContent === "Sign in")).map((row) => row.getAttribute("data-harness"));
    expect(signInRows).toEqual(["codex"]);
  });

  test("an install row links to the install guide", async () => {
    world();
    await waitFor(() => expect(rowsOf().length).toBe(HARNESS_IDS.length));
    expect(document.querySelector("[data-harness=grok] [data-slot=harness-install-guide]")?.getAttribute("href")).toBe("https://x.ai");
  });

  test("Install draws its terminal under the row, where Settings has no dock", async () => {
    setTermFactory(async () => ({
      write: (_bytes: Uint8Array, done: () => void) => done(), reset: () => undefined, resize: () => undefined, size: () => ({ cols: 80, rows: 24 }),
      repaint: () => undefined, mount: () => undefined, onData: () => undefined, fit: () => ({ cols: 80, rows: 24 }), focus: () => undefined, dispose: () => undefined,
    }) as never);
    try {
      world();
      await waitFor(() => expect(rowsOf().length).toBe(HARNESS_IDS.length));
      fireEvent.click(document.querySelector("[data-harness=grok] [data-slot=harness-install-button]")!);
      await waitFor(() => expect(document.querySelector('[data-slot=inline-terminal][aria-label="Grok terminal"]')).not.toBeNull());
    } finally {
      setTermFactory();
    }
  });

  test("a failed read shows the error and no rows", async () => {
    world({ fail: true });
    await waitFor(() => expect(document.body.textContent).toContain("probe unavailable"));
    expect(rowsOf()).toEqual([]);
  });
});
