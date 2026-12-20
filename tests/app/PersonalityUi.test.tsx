import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";
import { afterEach, expect, spyOn, test } from "bun:test";
import { PERSONALITIES_ID, PersonalityCollection } from "@agent-harness/plugin-council/Ui";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AgentPersonality } from "@agent-harness/app/features/personalities/AgentPersonality";

releaseDom();
afterEach(cleanup);

test("Settings can assign a personality to the bundled Assistant and return to the agent default", async () => {
  const { client } = createDemoBackend({ validate: true });
  const held: { id: string; version: number; data: { personality: string | null } }[] = [];
  const create = spyOn({ save: (data: { personality: string | null }, { id }: { id: string }) => {
    held.push({ id, data, version: 1 });
  } }, "save");
  const collection = spyOn(client.pluginData, "collection").mockImplementation((plugin, name) => {
    expect(plugin).toBe(PERSONALITIES_ID);
    if (name === PersonalityCollection.Prompts) return {
      all: async function* () { yield { id: "skeptic", version: 1, data: { name: "Skeptic", text: "Check assumptions." } }; },
    } as never;
    return {
      all: async function* () { yield* held; },
      create,
      delete: async () => { held.length = 0; },
    } as never;
  });
  try {
    const view = render(<ClientProvider value={{ client, mode: "demo", label: "Personalities" }}>
      <QueryClientProvider client={createQueryClient()}><AgentPersonality agentId="assistant" /></QueryClientProvider>
    </ClientProvider>);
    const picker = view.getByRole("button", { name: "Personality" });
    await waitFor(() => {
      expect((picker as HTMLButtonElement).disabled).toBe(false);
      expect(picker.hasAttribute("data-disabled")).toBe(false);
      expect(picker.getAttribute("aria-disabled")).not.toBe("true");
    });
    fireEvent.click(picker);
    fireEvent.click(await view.findByRole("menuitem", { name: "Skeptic" }));
    await waitFor(() => expect(picker.textContent).toBe("Skeptic"));
    expect(create).toHaveBeenCalledWith({ personality: "skeptic" }, { id: "assistant", scopeKind: "user" });
    fireEvent.click(picker);
    fireEvent.click(await view.findByRole("menuitem", { name: "Agent default" }));
    await waitFor(() => expect(picker.textContent).toBe("Agent default"));
    expect(held).toEqual([]);
  } finally { collection.mockRestore(); await client.close(); }
});
