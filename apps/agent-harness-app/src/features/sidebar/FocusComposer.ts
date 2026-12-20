import { getFocusedPane } from "../layout/FocusedPane";

const COMPOSER = 'textarea[aria-label="Message"]';
export const focusComposer = (): void => {
  window.setTimeout(() => {
    const pane = getFocusedPane();
    const inPane = pane === null ? null : document.querySelector<HTMLElement>(`[data-pane-id="${pane.replace(/["\\]/g, "\\$&")}"] ${COMPOSER}`);
    (inPane ?? document.querySelector<HTMLElement>(COMPOSER))?.focus();
  }, 0);
};
