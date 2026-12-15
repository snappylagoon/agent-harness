import { useState } from "react";
import { afterEach, describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { Dialog, DialogContent, DialogTitle } from "@agent-harness/app/components/ui/dialog";
import { EntityPicker } from "@agent-harness/app/components/ui/entity-picker";
import type { PickerKind } from "@agent-harness/app/features/pickers/Kinds";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The entity picker in the DOM, inside a Dialog (the way the agent form uses it), on a stub client with fixed lists. Registered by `Ui.test.tsx`.

const skill = (name: string) => ({ name, description: `About ${name}`, loading: "always", plugin: null, inputs: [], origin: "user", editable: true, referenceCount: 0, brokenCount: 0 });
const tool = (name: string) => ({ name, description: `Does ${name}`, access: "read", enabled: true, workspace: null, plugin: null, server: null, groups: [], tokens: 1 });
const SKILLS = ["alpha", "beta", "gamma"].map(skill);
const TOOLS = Array.from({ length: 150 }, (_, index) => tool(`tool-${String(index).padStart(3, "0")}`));

const stub = {
  skills: { list: async () => ({ items: SKILLS, nextCursor: null }) },
  tools: { list: async () => ({ items: TOOLS, nextCursor: null }) },
  prompts: { list: async () => Promise.reject(new AgentError({ code: "token_scope_forbidden", message: "no", details: null })) },
} as unknown as AgentClient;

type Mount = { kind: PickerKind; multiple?: boolean; initial?: string | string[] | null; allowUnknown?: boolean };

function mount({ kind, multiple, initial, allowUnknown }: Mount) {
  const changes: unknown[] = [];
  function Host() {
    const [value, setValue] = useState<string | string[] | null>(initial ?? (multiple === true ? [] : null));
    const common = { kind, ariaLabel: "Pick", ...(allowUnknown === true ? { allowUnknown } : {}) };
    return (
      <Dialog open>
        <DialogContent>
          <DialogTitle>Form</DialogTitle>
          {multiple === true ? (
            <EntityPicker {...common} multiple value={value as string[]} onChange={(next) => { changes.push(next); setValue(next); }} />
          ) : (
            <EntityPicker {...common} value={value as string | null} onChange={(next) => { changes.push(next); setValue(next); }} />
          )}
        </DialogContent>
      </Dialog>
    );
  }
  render(
    <ClientProvider value={{ client: stub, mode: "demo", label: "t" }}>
      <QueryClientProvider client={createQueryClient()}>
        <Host />
      </QueryClientProvider>
    </ClientProvider>,
  );
  const body = within(document.body);
  return {
    body,
    changes,
    open: async () => {
      fireEvent.click(await waitFor(() => body.getByRole("combobox", { name: "Pick" })));
      return await waitFor(() => body.getByRole("listbox", { name: "Pick" }));
    },
    option: (name: string) => body.getByRole("option", { name: new RegExp(name) }),
  };
}

export function pickersTests(): void {
  describe("the entity picker", () => {
    afterEach(cleanup);

    test("single mode: a pick answers the id and closes the list", async () => {
      const ui = mount({ kind: "skills" });
      await ui.open();
      fireEvent.click(await waitFor(() => ui.option("beta")));
      expect(ui.changes).toEqual(["beta"]);
      await waitUntilGone(() => ui.body.queryByRole("listbox"));
    });

    test("multiple mode: picks toggle, the list stays open, the value shows as chips that can be removed", async () => {
      const ui = mount({ kind: "skills", multiple: true });
      const list = await ui.open();
      fireEvent.click(await waitFor(() => ui.option("alpha")));
      fireEvent.click(ui.option("gamma"));
      expect(ui.changes.at(-1)).toEqual(["alpha", "gamma"]);
      expect(list.getAttribute("aria-multiselectable")).toBe("true");
      expect(ui.option("alpha").getAttribute("aria-selected")).toBe("true");
      expect(ui.option("beta").getAttribute("aria-selected")).toBe("false");
      expect(ui.body.getByRole("listbox", { name: "Pick" })).toBeTruthy();
      expect(ui.body.getByRole("combobox", { name: "Pick" }).textContent).toContain("2 selected");
      fireEvent.click(ui.body.getByRole("button", { name: "Remove alpha" }));
      expect(ui.changes.at(-1)).toEqual(["gamma"]);
      fireEvent.click(ui.option("gamma"));
      expect(ui.changes.at(-1)).toEqual([]);
    });

    test("allowUnknown: a name the list lacks is a warning chip and stays when another is toggled", async () => {
      const ui = mount({ kind: "skills", multiple: true, initial: ["ghost", "alpha"], allowUnknown: true });
      await ui.open();
      const chip = await waitFor(() => {
        const found = document.body.querySelector("[data-chip='ghost'][data-unknown]");
        if (found === null) {
          throw new Error("no warning chip yet");
        }
        return found;
      });
      expect(chip.textContent).toContain("ghost");
      fireEvent.click(ui.option("alpha"));
      expect(ui.changes.at(-1)).toEqual(["ghost"]);
    });

    test("more than 100 rows draws 100 and a hint; a search reaches the rest", async () => {
      const ui = mount({ kind: "tools" });
      const list = await ui.open();
      await waitFor(() => expect(within(list).getAllByRole("option").length).toBe(100));
      expect(document.body.querySelector("[data-more]")).not.toBeNull();
      fireEvent.change(ui.body.getByLabelText("Search tools"), { target: { value: "tool-149" } });
      await waitFor(() => expect(within(list).getAllByRole("option").length).toBe(1));
      expect(document.body.querySelector("[data-more]")).toBeNull();
    });

    test("Backspace on the trigger removes the last chip", async () => {
      const ui = mount({ kind: "skills", multiple: true, initial: ["alpha", "beta"] });
      const trigger = await waitFor(() => ui.body.getByRole("combobox", { name: "Pick" }));
      fireEvent.keyDown(trigger, { key: "Backspace" });
      expect(ui.changes.at(-1)).toEqual(["alpha"]);
    });

    test("a token that may not read the prompts sees no prompt picker", async () => {
      const ui = mount({ kind: "prompts" });
      await waitUntilGone(() => ui.body.queryByRole("combobox", { name: "Pick" }));
    });
  });
}
