import { getFocusedPane } from "../layout/FocusedPane";

/** Focus the landing's composer once it is on the page (the landing also focuses it itself when it opens). */
const COMPOSER = 'textarea[aria-label="Message"]';
export const focusComposer = (): void => {
  // In a dock the composer of the focused pane; anywhere else the one on the page.
  window.setTimeout(() => {
    const pane = getFocusedPane();
    const inPane = pane === null ? null : document.querySelector<HTMLElement>(`[data-pane-id="${pane.replace(/["\\]/g, "\\$&")}"] ${COMPOSER}`);
    (inPane ?? document.querySelector<HTMLElement>(COMPOSER))?.focus();
  }, 0);
};
