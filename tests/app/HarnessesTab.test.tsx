import { afterEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { HarnessesTab } from "@agent-harness/app/features/settings/HarnessesTab";
import type { AiClient } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

// Settings > Harnesses on the demo backend: four rows with their states, Refresh asks the host to probe again, a failed read shows the error.

afterEach(cleanup);

type Client = ReturnType<typeof createDemoBackend>["client"];

function world(options: { fail?: boolean } = {}) {
  const demo = createDemoBackend({ validate: true });
  const calls: unknown[] = [];
  const client = {
    ...demo.client,
    harnesses: {
      ...demo.client.harnesses,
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
  return { calls };
}

const rowsOf = () => [...document.querySelectorAll("[data-harness]")].map((el) => [el.getAttribute("data-harness"), el.getAttribute("data-state")]);

describe("HarnessesTab", () => {
  test("lists the four harnesses with their states", async () => {
    world();
    await waitFor(() => expect(rowsOf()).toEqual([["claude_code", "ready"], ["codex", "signed_out"], ["grok", "missing"], ["antigravity", "outdated"]]));
    expect(document.querySelector("[data-harness=codex] [data-slot=harness-action]")?.textContent).toBe("codex login");
  });

  test("Refresh asks the host with refresh true", async () => {
    const w = world();
    await waitFor(() => expect(rowsOf().length).toBe(4));
    fireEvent.click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Refresh"))!);
    await waitFor(() => expect(w.calls).toContainEqual({ refresh: true }));
  });

  test("a failed read shows the error and no rows", async () => {
    world({ fail: true });
    await waitFor(() => expect(document.body.textContent).toContain("probe unavailable"));
    expect(rowsOf()).toEqual([]);
  });
});
