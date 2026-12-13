import type { Page } from "playwright-core";

// The moves of the dock the specs share: the panes of the page, a palette command, and a real pointer drag of a sidebar row onto a pane.

export const panes = (page: Page) => page.locator("[data-pane-id]");
export const paneOf = (page: Page, sessionId: string) => page.locator(`[data-pane-session="${sessionId}"]`);

/** A palette command by its label; waits for the dialog to close (a dialog in the page keeps the dock's chords from running). */
export async function palette(page: Page, command: string): Promise<void> {
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).getByText(command, { exact: true }).click();
  await page.getByRole("dialog", { name: "Command palette" }).waitFor({ state: "detached", timeout: 10_000 });
}

/** A real pointer drag of a sidebar row onto the right edge of a pane (the drop opens the session to the right of it). */
export async function dropRightOf(page: Page, title: string, targetSession: string): Promise<void> {
  const row = page.getByRole("link", { name: title }).first();
  const target = paneOf(page, targetSession).first();
  await row.waitFor({ state: "visible", timeout: 30_000 });
  await target.waitFor({ state: "visible", timeout: 30_000 });
  const from = (await row.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.move(to.x + to.width - 6, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
}
