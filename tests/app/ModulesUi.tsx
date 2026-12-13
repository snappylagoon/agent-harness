import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import type { ReactNode } from "react";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ThemeProvider } from "@agent-harness/app/features/theme/ThemeProvider";
import { HOST_KEY, installHostObject } from "@agent-harness/app/modules/HostObject";
import type { HostObject } from "@agent-harness/app/modules/HostObject";
import { configureLoader, resetLoader } from "@agent-harness/app/modules/Loader";
import { contributionsOf } from "@agent-harness/app/slots/Manifest";
import type { UiView } from "@agent-harness/app/slots/Manifest";
import { SlotEntry } from "@agent-harness/app/slots/Slot";
import { resetSession, setActions } from "@agent-harness/app/slots/Session";
import { applyViews } from "@agent-harness/app/slots/Sync";
import { CRASH_LIMIT } from "@agent-harness/app/slots/Crashes";
import { UiSlot, createSlotRegistry } from "@agent-harness/app/slots/Slots";
import type { AnyContribution } from "@agent-harness/app/slots/Slots";

import { UI_SDK_COMPONENTS } from "../../packages/ui-sdk/src/Components";
import { cleanup, render, waitFor } from "./Dom";

// UI plugins' code modules in the app (docs/specs/UI_PLUGINS_PLAN.md 4.3): the host object, the loader, the entry and the crash count. The module files are
// not served: the loader's importer is replaced by one that imports a fixture, and the window counts as the desktop app. Registered by `Ui.test.tsx`.

const FIXTURE = pathToFileURL(join(import.meta.dir, "fixtures", "hello-module.js")).href;
const WAIT = { timeout: 3000 };

const view = (hash: string, slot = "app.sidebar.right", extra: Record<string, unknown> = {}, css?: string, scope?: string[]): UiView => ({
  id: "ui-plugins/hello.panel",
  owner: "ui-plugins",
  entry: { slot, order: 1, kind: "module", title: "Hello", entry: "module.js", ...extra },
  module: { plugin: "hello", file: "module.js", hash, ...(css === undefined ? {} : { css }), ...(scope === undefined ? {} : { scope }) },
});

const entryOf = (given: UiView): ReactNode => {
  const contribution = contributionsOf(given)[0] as AnyContribution;
  const demo = createDemoBackend({ validate: true });
  return (
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
      <ThemeProvider>
        <SlotEntry entry={contribution as never} ctx={{} as never} position={{ index: 0, count: 1 }} />
      </ThemeProvider>
    </ClientProvider>
  );
};

const desktop = (importer: (url: string) => Promise<Record<string, unknown>> = () => import(FIXTURE)): void => configureLoader({ desktop: () => true, importer });

export function modulesTests(): void {
 describe("ui modules", () => {
  beforeAll(() => void installHostObject());
  afterEach(() => {
    cleanup();
    resetSession();
    resetLoader();
  });

  describe("a code module", () => {
    test("draws with the host's own React and components", async () => {
      desktop();
      const shown = render(entryOf(view("a1")));
      const button = await shown.findByText("Hello module");
      expect(button.getAttribute("data-slot")).toBe("button");
      expect((globalThis as Record<string, unknown>)[HOST_KEY]).toBeDefined();
      expect((globalThis as unknown as Record<string, HostObject>)[HOST_KEY]!.react).toBe(await import("react"));
      expect(document.querySelector('[data-ui-module="hello"]')).not.toBeNull();
    });

    test("a module that throws while rendering shows the placeholder, and the third crash turns the plugin off", async () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      const disable = mock(async (_id: string) => {});
      setActions({ retry: () => {}, disable });
      desktop(async () => ({
        default: () => () => {
          throw new Error("boom");
        },
      }));
      for (let crash = 1; crash <= CRASH_LIMIT; crash += 1) {
        const shown = render(entryOf(view("b1")));
        await waitFor(() => expect(document.querySelector("[data-ui-placeholder=ui-plugins]")).not.toBeNull(), WAIT);
        expect(disable).toHaveBeenCalledTimes(crash < CRASH_LIMIT ? 0 : 1);
        shown.unmount();
      }
      quiet.mockRestore();
      expect(disable.mock.calls[0]![0]).toBe("hello");
    });

    test("a new hash imports again and starts the module afresh", async () => {
      const urls: string[] = [];
      desktop(async (url) => {
        urls.push(url);
        const { react: React } = (globalThis as unknown as Record<string, HostObject>)[HOST_KEY]!;
        return { default: () => React.createElement("p", null, url.endsWith("v=f2") ? "second" : "first") };
      });
      const shown = render(entryOf(view("f1")));
      await shown.findByText("first");
      shown.rerender(entryOf(view("f2")));
      await shown.findByText("second");
      expect(urls).toHaveLength(2);
      expect(urls[0]).toMatch(/^http:\/\/agh-ui\.localhost\/hello\/module\.js\?v=f1$|^agh-ui:\/\/localhost\/hello\/module\.js\?v=f1$/);
    });

    test("its client lets a declared scope through, refuses the rest with a teaching error, and holds no token", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const seen: string[] = [];
      desktop(async () => ({
        default: (api: { client: Record<string, Record<string, () => Promise<unknown>>> }) => () => {
          void api.client["sessions"]!["list"]!().then(() => seen.push("allowed"));
          try {
            void api.client["sessions"]!["create"]!();
          } catch (error) {
            seen.push((error as Error).message);
          }
          seen.push(Object.keys(api.client).includes("token") ? "token" : "no token");
          return null;
        },
      }));
      render(entryOf(view("a3", "app.sidebar.right", {}, undefined, ["sessions:read"])));
      await waitFor(() => expect(seen).toHaveLength(3), WAIT);
      expect(seen).toContain("allowed");
      expect(seen).toContain("api.client.sessions.create needs scope sessions:write; add it to requires.scope in ui.plugin.json");
      expect(seen).toContain("no token");
      warn.mockRestore();
    });

    test("an export that is not a function is an error naming the module", async () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      desktop(async () => ({ default: 3 }));
      const shown = render(entryOf(view("e1")));
      await shown.findByText('module "hello" does not export "default" as a function', { exact: false });
      quiet.mockRestore();
    });

    test("in a browser window it shows a notice and loads nothing", async () => {
      const importer = mock(async (_url: string) => ({}));
      configureLoader({ desktop: () => false, importer });
      const shown = render(entryOf(view("d1")));
      await shown.findByText("Module plugins need the desktop app");
      expect(importer).not.toHaveBeenCalled();
    });

    test("its stylesheet is linked once, and goes when the plugin leaves", async () => {
      desktop();
      // happy-dom does not load files: it counts a stylesheet as loaded
      (window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
      const shown = render(
        <>
          {entryOf(view("c1", "app.sidebar.right", {}, "module.css"))}
          {entryOf(view("c1", "chat.aside", {}, "module.css"))}
        </>,
      );
      await shown.findAllByText("Hello module");
      expect(document.querySelectorAll('link[data-ui-plugin="hello"]')).toHaveLength(1);
      applyViews(createSlotRegistry(), [], new Map());
      expect(document.querySelectorAll('link[data-ui-plugin="hello"]')).toHaveLength(0);
    });

    test("every slot that takes the kind builds a contribution", () => {
      for (const slot of [UiSlot.AppNavItem, UiSlot.SettingsTab, UiSlot.AppSidebarRight, UiSlot.AppFloating, UiSlot.ChatComposer, UiSlot.ChatAside]) {
        expect(contributionsOf(view("a2", slot))).toHaveLength(1);
      }
      expect(contributionsOf({ ...view("a2"), module: undefined })).toHaveLength(0);
    });
  });

  describe("the host object", () => {
    test("is frozen, cannot be replaced, and holds exactly the SDK's components", () => {
      const host = installHostObject();
      expect(installHostObject()).toBe(host);
      expect(Object.keys(host.ui)).toEqual([...UI_SDK_COMPONENTS]);
      expect(Object.isFrozen(host)).toBe(true);
      expect(() => ((globalThis as Record<string, unknown>)[HOST_KEY] = {})).toThrow();
    });
  });
 });
}
