import "./DomRegister";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeAll } from "bun:test";
import { createElement, type ReactNode } from "react";
import type { RenderOptions } from "@testing-library/react";
import { AppLocalization } from "@agent-harness/app/features/localization/AppLocalization";

const rtl = await import("@testing-library/react");
const { resetBoxes } = await import("@agent-harness/app/modules/ComposerApi");
const { pinFlagDefault } = await import("@agent-harness/app/features/settings/Flags");

pinFlagDefault("composerCodemirror", false);

export { setOnScreen } from "./DomRegister";
rtl.configure({ asyncUtilTimeout: 10_000 });
export const { fireEvent, waitFor, within } = rtl;

export async function choosePopupOption(trigger: HTMLElement, name: string | RegExp): Promise<void> {
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  const popup = await within(document.body).findByRole("listbox");
  pressTab(await within(popup).findByRole("option", { name }));
}

export function render(ui: ReactNode, options?: RenderOptions) {
  // Reused Happy DOM windows may retain about:blank or a download's blob URL.
  // Restore a usable base without navigating or discarding this test's route.
  if (window.location.protocol === "about:" || window.location.protocol === "blob:") {
    const { search, hash } = window.location;
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://localhost/${search}${hash}`);
  }
  const Wrapper = options?.wrapper;
  return rtl.render(ui, { ...options, wrapper: ({ children }) => createElement(AppLocalization, { development: false, children: Wrapper ? createElement(Wrapper, null, children) : children }) });
}

export const cleanup = (): void => {
  rtl.cleanup();
  document.body.onclick = null;
  resetBoxes();
};

export const pressTab = (tab: HTMLElement): void => {
  for (const type of ["pointerDown", "mouseDown", "pointerUp", "mouseUp", "click"] as const) {
    rtl.fireEvent[type](tab);
  }
};

export const waitUntilGone = (find: () => unknown, options?: Parameters<typeof rtl.waitFor>[1]): Promise<void> =>
  rtl.waitFor(() => {
    if (find() !== null) {
      throw new Error("still on the page");
    }
  }, options);

/**
 * Turns the React act() environment off for the file (its tests wait with waitFor, not act) and puts the previous value back after it.
 * Bun runs all test files of one command in one process, so a value left behind breaks the act() calls of every later file.
 */
export function quietActEnvironment(): void {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let previous: boolean | undefined;
  beforeAll(() => {
    previous = scope.IS_REACT_ACT_ENVIRONMENT;
    scope.IS_REACT_ACT_ENVIRONMENT = false;
  });
  afterAll(() => {
    scope.IS_REACT_ACT_ENVIRONMENT = previous;
  });
}

export function releaseDom(): void {
  afterAll(async () => {
    rtl.cleanup();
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
