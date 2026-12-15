import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { GlobalPromptEditor } from "@agent-harness/app/features/settings/OperationPromptEditor";
import { DEMO_PROMPT_ID } from "@agent-harness/app/lib/Wire";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The history of the settings hosts in the DOM, on the demo world: an agent (the `v N` badge, a restore that reads the list again, the deleted filter), the
// global prompt (what Reset says about getting the file back), the skills (history for the person's own, a copy for the rest) and an MCP server (a restore the
// host's reason disables). Registered by `Ui.test.tsx`.

type Demo = ReturnType<typeof createDemoBackend>;

async function open(demo: Demo, tab: string) {
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = "#/settings";
  const view = render(<App connection={connection} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: tab })));
  return view;
}

const agentYaml = (name: string, instructions: string): string => `version: 1\nagent: ${name}\ndescription: A test agent\ninstructions: ${instructions}\n`;
const inBody = () => within(document.body);

const versionRow = (key: string, version: number, redacted: boolean) => ({
  kind: "mcp_server",
  key,
  version,
  contentHash: `hash${version}`,
  parentVersion: null,
  restoredFrom: null,
  renamedFrom: null,
  author: "demo-user",
  source: "app",
  note: null,
  redacted,
  purged: false,
  createdAt: "2026-01-01T00:00:00Z",
});

export function historyHostsTests(): void {
  describe("the history in the settings hosts", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test("an agent shows its version, only a user one has History, and a restore reads the list again", async () => {
      const demo = createDemoBackend({ validate: true });
      await demo.client.agents.save({ yaml: agentYaml("hist-agent", "First."), scope: "user" });
      await demo.client.agents.save({ yaml: agentYaml("hist-agent", "Second."), scope: "user", agentId: "hist-agent" });
      let lists = 0;
      const list = demo.client.agents.list.bind(demo.client.agents);
      demo.client.agents.list = ((params: never) => {
        lists += 1;
        return list(params);
      }) as never;
      const view = await open(demo, "Agents");
      const row = await waitFor(() => {
        const found = view.container.querySelector<HTMLElement>("[data-agent=hist-agent]");
        if (found === null) {
          throw new Error("the agent is not listed yet");
        }
        return found;
      });
      expect(row.querySelector("[data-slot=agent-version]")!.textContent).toBe("v 2");
      expect(view.container.querySelector("[data-agent=code-reviewer] [data-slot=agent-version]")).toBeNull();
      fireEvent.click(within(row).getByRole("button", { name: "Edit hist-agent" }));
      const dialog = await waitFor(() => inBody().getByRole("dialog"));
      fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "History" })));
      await waitFor(() => within(dialog).getByRole("list", { name: "Versions" }));
      const before = lists;
      fireEvent.click(within(dialog).getByRole("button", { name: "Restore version 1" }));
      fireEvent.click(await waitFor(() => within(inBody().getByRole("alertdialog")).getByRole("button", { name: "Restore" })));
      await waitFor(() => expect(lists).toBeGreaterThan(before));
    });

    test("a shipped agent opens read-only with no History", async () => {
      const view = await open(createDemoBackend({ validate: true }), "Agents");
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "View code-reviewer" })));
      const dialog = await waitFor(() => inBody().getByRole("dialog"));
      expect(within(dialog).queryByRole("button", { name: "History" })).toBeNull();
    });

    test("the Deleted filter lists a deleted agent, which opens with its history", async () => {
      const demo = createDemoBackend({ validate: true });
      await demo.client.agents.save({ yaml: agentYaml("gone-agent", "Bye."), scope: "user" });
      await demo.client.agents.delete({ agentId: "gone-agent" });
      const view = await open(demo, "Agents");
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Deleted" })));
      const list = await waitFor(() => view.getByRole("list", { name: "Documents with a history" }));
      fireEvent.click(within(list).getByRole("button", { name: /user:gone-agent/ }));
      await waitFor(() => within(inBody().getByRole("dialog")).getByRole("list", { name: "Versions" }));
    });

    test.each([
      ["a reset that recorded a version", 5, "restorable from History"],
      ["a reset that recorded none", null, "cannot be undone"],
    ])("the global prompt, %s, says: %s", async (_name, version, said) => {
      const demo = createDemoBackend({ validate: true });
      const text = (await demo.client.prompts.get({ id: DEMO_PROMPT_ID })).fileText;
      await demo.client.prompts.set({ id: DEMO_PROMPT_ID, text });
      const reset = demo.client.prompts.reset.bind(demo.client.prompts);
      demo.client.prompts.reset = (async (params: never) => ({ ...(await reset(params)), version })) as never;
      render(
        <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
          <QueryClientProvider client={createQueryClient()}>
            <GlobalPromptEditor id={DEMO_PROMPT_ID} />
          </QueryClientProvider>
        </ClientProvider>,
      );
      fireEvent.click(await waitFor(() => inBody().getByRole("button", { name: "Reset" })));
      fireEvent.click(within(await waitFor(() => inBody().getByRole("alertdialog"))).getByRole("button", { name: "Reset" }));
      const status = await waitFor(() => inBody().getByRole("status", { hidden: true }));
      expect(status.textContent).toContain(said);
      expect(status.textContent).not.toContain(said === "cannot be undone" ? "restorable" : "cannot be undone");
    });

    test("skills: a user row has History and no copy; a read-only row has Copy to my skills (a user copy) and no History", async () => {
      const demo = createDemoBackend({ validate: true });
      const list = demo.client.skills.list.bind(demo.client.skills);
      demo.client.skills.list = (async (params: never) => {
        const out = await list(params);
        return { ...out, items: [...out.items, { name: "my-skill", description: "Mine", loading: "on_demand", plugin: null, inputs: [], origin: "user", editable: true, referenceCount: 0, brokenCount: 0 }] };
      }) as never;
      const puts: Record<string, unknown>[] = [];
      const put = demo.client.skills.put.bind(demo.client.skills);
      demo.client.skills.put = ((params: Record<string, unknown>) => {
        puts.push(params);
        return put(params as never);
      }) as never;
      const view = await open(demo, "Skills");
      const region = await waitFor(() => view.getByRole("region", { name: "Skills in use" }));
      const mine = await waitFor(() => region.querySelector<HTMLElement>("[data-skill=my-skill]")!);
      expect(within(mine).queryByRole("button", { name: "History of my-skill" })).not.toBeNull();
      expect(within(mine).queryByRole("button", { name: /to my skills/ })).toBeNull();
      const shipped = region.querySelector<HTMLElement>("[data-skill=house-style]")!;
      expect(within(shipped).queryByRole("button", { name: /^History/ })).toBeNull();
      fireEvent.click(within(shipped).getByRole("button", { name: "Copy house-style to my skills" }));
      await waitFor(() => expect(puts).toHaveLength(1));
      expect(puts[0]!["name"]).toBe("house-style-copy");
      expect(String(puts[0]!["skillMd"])).toStartWith("---\nname: house-style-copy\n");
    });

    test.each([
      ["docs", "Secrets were scrubbed"],
      ["files", "stdio server"],
    ])("MCP server %s: its restore is disabled with the reason (%s)", async (id, reason) => {
      const demo = createDemoBackend({ validate: true });
      demo.client.versions.list = (async () => ({ items: [versionRow(id, 2, id === "docs"), versionRow(id, 1, id === "docs")], nextCursor: null })) as never;
      const view = await open(demo, "MCP servers");
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: `History of ${id}` })));
      fireEvent.click(await waitFor(() => inBody().getByRole("button", { name: "Restore version 1" })));
      const dialog = await waitFor(() => inBody().getByRole("alertdialog"));
      expect(within(dialog).getByRole("note").textContent).toContain(reason);
      expect((within(dialog).getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(true);
    });
  });
}
