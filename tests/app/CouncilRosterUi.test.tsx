import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { choosePopupOption, cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { HarnessId } from "@agent-harness/core/Harnesses";
import { MemberIsolation, MemberKind } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member } from "@agent-harness/plugin-council/Ui";
import { councilRosterCommand } from "@agent-harness/app/features/council/Council";
import { CouncilComposerControls, useCouncilComposer } from "@agent-harness/app/features/council/CouncilComposer";
import { CouncilMemberBoard, CouncilRunOptions } from "@agent-harness/app/features/council/CouncilMemberBoard";

releaseDom();
afterEach(cleanup);

const NATIVE_NOTE = "Cannot be restricted: this member runs in an installed harness";

function Harness({ onSave }: { readonly onSave: (roster: CouncilRoster) => void }) {
  const council = useCouncilComposer(null, "test:model", true);
  return <CouncilComposerControls council={council} disabled={false} onSave={() => onSave(council.setup!.roster!)} />;
}

/** Renders the composer controls with Council offered, saves the roster and returns the JSON the save command sends. */
async function saveRoster(edit: (panel: ReturnType<typeof within>) => void | Promise<void>): Promise<Record<string, unknown>> {
  const { client } = createDemoBackend({ validate: true });
  const original = client.commands.list.bind(client.commands);
  const list = spyOn(client.commands, "list").mockImplementation(async (params, options) => {
    const result = await original(params, options);
    return { ...result, items: [...result.items, { ...result.items[0]!, id: "council", name: "council", kind: "action", plugin: "council", enabled: true, allowed: true, standing: "active" }] };
  });
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({ all: async function* () {} } as never);
  let saved: CouncilRoster | null = null;
  try {
    const view = render(<ClientProvider value={{ client, mode: "demo", label: "Roster fixture" }}>
      <QueryClientProvider client={createQueryClient()}><Harness onSave={(roster) => { saved = roster; }} /></QueryClientProvider>
    </ClientProvider>);
    await view.findByRole("region", { name: "Council members" });
    await edit(within(view.container));
    fireEvent.click(view.getByRole("button", { name: "Save members" }));
    await waitFor(() => expect(saved).not.toBeNull());
    return JSON.parse((councilRosterCommand("session-1", saved!).arguments as { roster: string }).roster);
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); await client.close(); }
}

describe("Council roster read only and isolation", () => {
  test("a roster without choices sends neither option", async () => {
    const roster = await saveRoster(() => {});
    expect(roster).not.toHaveProperty("readOnly");
    expect(roster).not.toHaveProperty("isolation");
  });

  test.each([
    ["Council read only", "click", true],
    ["Council isolation", "choose", MemberIsolation.Shared],
  ] as const)("the council-level %s choice is sent in the roster", async (label, event, expected) => {
    const roster = await saveRoster(async (panel) => {
      const control = panel.getByLabelText(label);
      if (event === "click") fireEvent.click(panel.getByRole("checkbox", { name: label }));
      else await choosePopupOption(control, "Shared workspace");
    });
    expect(roster).toMatchObject(label === "Council read only" ? { readOnly: expected } : { isolation: expected });
  });

  test.each([
    ["Read only for", "Read only", { readOnly: true }],
    ["Read only for", "Can change files", { readOnly: false }],
    ["Isolation for", "Shared workspace", { isolation: MemberIsolation.Shared }],
  ] as const)("a member %s choice %s is sent on that member only", async (prefix, value, expected) => {
    const roster = await saveRoster(async (panel) => {
      const first = within(panel.getAllByRole("group")[0]!);
      await choosePopupOption(first.getByLabelText(new RegExp(`^${prefix}`)), value);
    }) as { members: Record<string, unknown>[]; chair: Record<string, unknown> };
    expect(roster.members[0]).toMatchObject(expected);
    expect(roster.members[1]).not.toHaveProperty(Object.keys(expected)[0]!);
    expect(roster.chair).not.toHaveProperty(Object.keys(expected)[0]!);
  });

  test("choosing the council default removes the member override", async () => {
    const roster = await saveRoster(async (panel) => {
      const first = within(panel.getAllByRole("group")[0]!);
      const control = first.getByLabelText(/^Read only for/);
      await choosePopupOption(control, "Read only");
      await choosePopupOption(control, "Council default");
    }) as { members: Record<string, unknown>[] };
    expect(roster.members[0]).not.toHaveProperty("readOnly");
  });
});

describe("Council native harness members", () => {
  const native: Member = { kind: MemberKind.Agent, agentId: "assistant", harness: HarnessId.ClaudeCode, role: "Native" };

  test("a native member cannot be restricted and says why", async () => {
    const { client } = createDemoBackend({ validate: true });
    const view = render(<ClientProvider value={{ client, mode: "demo", label: "Roster fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <CouncilMemberBoard members={[{ id: "a", definition: native }]} disabled={false} sessionRoster chatModel="" onAdd={() => {}} onRemove={() => {}} onChange={() => {}} />
      </QueryClientProvider>
    </ClientProvider>);
    const card = within(view.getByRole("group", { name: "Native" }));
    expect(card.getByLabelText("Read only for Native").hasAttribute("disabled") || card.getByLabelText("Read only for Native").getAttribute("aria-disabled") === "true").toBe(true);
    expect(card.getByText(NATIVE_NOTE)).toBeTruthy();
    cleanup();
    await client.close();
  });

  test.each([[true, true], [false, false]])("the council read only note shows only for read only %s with a native member: %s", (readOnly, shown) => {
    const view = render(<CouncilRunOptions readOnly={readOnly} isolation={undefined} members={[native]} disabled={false} onReadOnly={() => {}} onIsolation={() => {}} />);
    expect(view.queryByText("Read only does not apply to members that use an installed harness.") !== null).toBe(shown);
  });
});
