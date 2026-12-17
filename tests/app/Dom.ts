import "./DomRegister";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll } from "bun:test";
import { createElement, type ReactNode } from "react";
import type { RenderOptions } from "@testing-library/react";
import { AppLocalization } from "@agent-harness/app/features/localization/AppLocalization";

// The testing library (and React DOM under it) read `document` when they load, so they are imported dynamically, after `DomRegister` has
// installed happy-dom (a static `export * from` is evaluated before it).
const rtl = await import("@testing-library/react");
const { resetBoxes } = await import("@agent-harness/app/modules/ComposerApi");
const { pinFlagDefault } = await import("@agent-harness/app/features/settings/Flags");

// The app opens the CodeMirror message box by default. Most component tests drive the plain text box, so they start with it; the files about the CodeMirror box set the flag themselves.
pinFlagDefault("composerCodemirror", false);

export { setOnScreen } from "./DomRegister";
// A route resolves its session, then loads a lazy chunk; a cold chunk takes longer than the library's 1 s default (and than 4 s) on a busy machine.
// A waitFor that can succeed returns at once, so a generous ceiling costs nothing; a real failure is reported 10 s later.
rtl.configure({ asyncUtilTimeout: 10_000 });
export const { fireEvent, waitFor, within } = rtl;

/** Feature fixtures get the same English localization boundary as the app. */
export function render(ui: ReactNode, options?: RenderOptions) {
  const Wrapper = options?.wrapper;
  return rtl.render(ui, { ...options, wrapper: ({ children }) => createElement(AppLocalization, { development: false, children: Wrapper ? createElement(Wrapper, null, children) : children }) });
}

/** Unmount, and forget the host's composer drafts (they outlive a mount, so one test's typing would show in the next test's box). */
export const cleanup = (): void => {
  rtl.cleanup();
  // React sets `onclick = noop` on the body when a portal (a dialog) listens for clicks there; the body would then look clickable to the in-page driver tests that run later in the same process.
  document.body.onclick = null;
  resetBoxes();
};

/** Press a tab of the dock the way a pointer does: the library switches tabs on the press, so a bare `click` does nothing. */
export const pressTab = (tab: HTMLElement): void => {
  for (const type of ["pointerDown", "mouseDown", "pointerUp", "mouseUp", "click"] as const) {
    rtl.fireEvent[type](tab);
  }
};

/** Wait until `find` returns null. Never `waitFor(() => expect(element).toBeNull())`: while the element is still there, the failed assertion prints the whole happy-dom node (about nine seconds each time). */
export const waitUntilGone = (find: () => unknown, options?: Parameters<typeof rtl.waitFor>[1]): Promise<void> =>
  rtl.waitFor(() => {
    if (find() !== null) {
      throw new Error("still on the page");
    }
  }, options);

// A DOM for the component tests. `DomRegister` runs once per process (module cache) and the testing library binds to that window when it loads, so the
// window must outlive every file of the process: a per-file `unregister()` removed it for the files that ran after ("document is not defined"), and a
// second `unregister()` threw "Happy DOM has not previously been globally registered". `releaseDom()` goes in a file's top level and settles that file's
// work; the window is closed once, when the process ends. `bun run test` still runs Ui.test.tsx and the Automation files in their own processes.
export function releaseDom(): void {
  afterAll(async () => {
    // React and Base UI schedule work (animations, focus, toasts) that must run before the next file starts.
    rtl.cleanup();
    // The window is shared by every file: what one file leaves on it is what the next one reads. React sets `onclick` on a container it renders into (the browser driver
    // then sees the body as clickable), and a selection outlives the DOM it was made in (a row click then reads as the end of a text selection).
    document.body.onclick = null;
    window.getSelection()?.removeAllRanges();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

process.once("beforeExit", () => {
  if (GlobalRegistrator.isRegistered) {
    void GlobalRegistrator.unregister();
  }
});
