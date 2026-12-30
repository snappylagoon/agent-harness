import { afterEach, describe, expect, test } from "bun:test";

import { choosePopupOption, cleanup, pressTab, render, waitFor, within } from "./Dom";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { HarnessField } from "@agent-harness/app/features/sessions/HarnessField";
import type { AiClient } from "@agent-harness/client-sdk";


afterEach(cleanup);

function world(value: string | null) {
  const demo = createDemoBackend({ validate: true });
  const changes: (string | null)[] = [];
  render(
    <ClientProvider value={{ client: demo.client, ai: {} as AiClient, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <HarnessField value={value} inherited={null} onChange={(next) => changes.push(next)} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  return changes;
}

const trigger = () => document.querySelector<HTMLElement>("#session-harness")!;
const note = () => document.querySelector("[data-slot=harness-note]")?.textContent ?? "";
const popupOptions = async () => {
  if (trigger().getAttribute("aria-expanded") !== "true") pressTab(trigger());
  const popup = await within(document.body).findByRole("listbox");
  await waitFor(() => expect(within(popup).getAllByRole("option").length).toBe(6));
  return within(popup).getAllByRole("option");
};

describe("HarnessField", () => {
  test("lists the default and the five harnesses, and only the ready one is enabled", async () => {
    world(null);
    const options = await popupOptions();
    expect(options[0]!.textContent).toBe("agha (default)");
    expect(options.map((o) => o.getAttribute("aria-disabled") === "true")).toEqual([false, false, true, true, true, true]);
    expect(options[5]!.textContent).toBe("OpenCode (Not installed)");
  });

  test("choosing a ready harness reports it, and the default reports null", async () => {
    const changes = world(null);
    await popupOptions();
    await choosePopupOption(trigger(), /claude/i);
    await choosePopupOption(trigger(), "agha (default)");
    expect(changes).toEqual(["claude_code", null]);
  });

  test("a stored signed out harness stays chosen and shows the sign in hint", async () => {
    world("codex");
    await waitFor(() => expect(note()).toContain("Sign in under Settings > Harnesses"));
    expect(trigger().textContent).toMatch(/codex/i);
  });

  test("claude_code shows the own login note", async () => {
    world("claude_code");
    await waitFor(() => expect(note()).toContain("agha never handles your token"));
  });
});
