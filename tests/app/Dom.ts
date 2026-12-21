import "./DomRegister";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll } from "bun:test";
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
