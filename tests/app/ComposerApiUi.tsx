import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import type { ReactNode } from "react";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ReplaceableComposer } from "@agent-harness/app/features/surfaces/ComposerSlot";
import { ThemeProvider } from "@agent-harness/app/features/theme/ThemeProvider";
import { installHostObject } from "@agent-harness/app/modules/HostObject";
import { resetBoxes } from "@agent-harness/app/modules/ComposerApi";
import { configureLoader, resetLoader } from "@agent-harness/app/modules/Loader";
import { contributionsOf } from "@agent-harness/app/slots/Manifest";
import type { UiView } from "@agent-harness/app/slots/Manifest";
import { CRASH_LIMIT } from "@agent-harness/app/slots/Crashes";
import { resetSession, setActions } from "@agent-harness/app/slots/Session";
import { SlotsProvider } from "@agent-harness/app/slots/Slot";
import { UiSlot, createSlotRegistry } from "@agent-harness/app/slots/Slots";
import type { AnyContribution, ComposerSlotContext } from "@agent-harness/app/slots/Slots";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

// api.composer in the app (docs/specs/UI_PLUGINS_PLAN.md P8.1): a module in the slot `chat.composer` sends and stops through the slot context, keeps its draft in the
// host, cannot answer an approval, and a call that throws counts as a plugin crash. Registered by `Ui.test.tsx`.

const FIXTURE = pathToFileURL(join(import.meta.dir, "fixtures", "composer-module.js")).href;
const WAIT = { timeout: 3000 };

const view: UiView = {
  id: "ui-plugins/box.composer",
  owner: "ui-plugins",
  entry: { slot: "chat.composer", order: 1, kind: "module", title: "Box", entry: "module.js" },
  module: { plugin: "box", file: "module.js", hash: "c1" },
};

const baseCtx = (extra: Partial<ComposerSlotContext> = {}): ComposerSlotContext => ({ sessionId: "s1", running: false, send: async () => {}, ...extra });

const mount = (ctx: ComposerSlotContext, entries: readonly UiView[] = [view]) => {
  const registry = createSlotRegistry();
  registry.register({ slot: UiSlot.ChatComposer, id: "app/composer", order: 0, replaceable: true, render: () => null });
  registry.replaceOwner("ui-plugins", entries.flatMap((given) => contributionsOf(given) as AnyContribution[]) as never);
  const demo = createDemoBackend({ validate: true });
  const tree = (given: ComposerSlotContext): ReactNode => (
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
      <ThemeProvider>
        <SlotsProvider registry={registry}>
          <ReplaceableComposer ctx={given} builtin={<p>built-in composer</p>} />
        </SlotsProvider>
      </ThemeProvider>
    </ClientProvider>
  );
  const shown = render(tree(ctx));
  return { shown, registry, again: (given: ComposerSlotContext) => shown.rerender(tree(given)) };
};

export function composerApiTests(): void {
  describe("api.composer", () => {
    beforeAll(() => void installHostObject());
    afterEach(() => {
      cleanup();
      resetSession();
      resetLoader();
      resetBoxes();
    });
    const desktop = (): void => configureLoader({ desktop: () => true, importer: () => import(FIXTURE) });
    const type = (text: string) => fireEvent.change(document.querySelector("textarea")!, { target: { value: text } });

    test("send goes through the slot context's send with the draft", async () => {
      desktop();
      const send = mock(async (_text: string, _files: readonly File[]) => {});
      const { shown } = mount(baseCtx({ send }));
      await shown.findByText("Send it");
      type("hello");
      await waitFor(() => expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("hello"), WAIT);
      fireEvent.click(shown.getByText("Send it"));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1), WAIT);
      expect(send.mock.calls[0]![0]).toBe("hello");
      await waitFor(() => expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe(""), WAIT);
    });

    test("busy and stop follow the slot context", async () => {
      desktop();
      const stop = mock(() => {});
      const { shown, again } = mount(baseCtx({ stop }));
      await shown.findByText("idle");
      again(baseCtx({ stop, running: true }));
      await shown.findByText("busy");
      fireEvent.click(shown.getByText("Stop it"));
      expect(stop).toHaveBeenCalledTimes(1);
    });

    test("the draft lives in the host: it survives the plugin going away and shows in a fresh mount", async () => {
      desktop();
      const first = mount(baseCtx());
      await first.shown.findByText("Send it");
      type("keep me");
      first.registry.replaceOwner("ui-plugins", []);
      await first.shown.findByText("built-in composer");
      first.shown.unmount();
      const second = mount(baseCtx());
      await second.shown.findByText("Send it");
      expect((document.querySelector("textarea") as HTMLTextAreaElement).value).toBe("keep me");
    });

    test("the api has no member that answers an approval or a question", async () => {
      desktop();
      const { shown } = mount(baseCtx());
      await shown.findByText("Send it");
      const members = document.querySelector("[data-members]")!.textContent!.split(",");
      expect(members.filter((name) => /approv|answer|ask|question/i.test(name))).toEqual([]);
      expect(members).toContain("send");
    });

    test("a call that throws counts as a plugin crash, and the third turns the plugin off", async () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      const disable = mock(async (_id: string) => {});
      setActions({ retry: () => {}, disable });
      desktop();
      const stop = mock(() => {
        throw new Error("boom");
      });
      const { shown } = mount(baseCtx({ stop }));
      await shown.findByText("Stop it");
      for (let call = 0; call < CRASH_LIMIT; call += 1) {
        fireEvent.click(shown.getByText("Stop it"));
      }
      quiet.mockRestore();
      expect(disable).toHaveBeenCalledTimes(1);
      expect(disable.mock.calls[0]![0]).toBe("box");
    });
  });
}
