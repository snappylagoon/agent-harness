import { afterEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { HarnessField } from "@agent-harness/app/features/sessions/HarnessField";
import type { AiClient } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

// The harness field of Session settings on the demo backend.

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

const select = () => document.querySelector<HTMLSelectElement>("#session-harness")!;
const option = (value: string) => [...select().options].find((o) => o.value === value)!;

describe("HarnessField", () => {
  test("lists the default and the four harnesses, and only the ready one is enabled", async () => {
    world(null);
    await waitFor(() => expect(select().options.length).toBe(5));
    expect(option("").textContent).toBe("agha (default)");
    expect([...select().options].map((o) => [o.value, o.disabled])).toEqual([["", false], ["claude_code", false], ["codex", true], ["grok", true], ["antigravity", true]]);
  });

  test("choosing a ready harness reports it, and the default reports null", async () => {
    const changes = world(null);
    await waitFor(() => expect(select().options.length).toBe(5));
    fireEvent.change(select(), { target: { value: "claude_code" } });
    fireEvent.change(select(), { target: { value: "" } });
    expect(changes).toEqual(["claude_code", null]);
  });

  test("a stored signed out harness stays chosen and shows the sign in hint", async () => {
    world("codex");
    await waitFor(() => expect(option("codex")).toBeDefined());
    expect(option("codex").disabled).toBe(false);
    expect(select().value).toBe("codex");
    expect(document.querySelector("[data-slot=harness-note]")?.textContent).toContain("Sign in under Settings > Harnesses");
  });

  test("claude_code shows the own login note", async () => {
    world("claude_code");
    await waitFor(() => expect(document.querySelector("[data-slot=harness-note]")?.textContent).toContain("agha never handles your token"));
  });
});
