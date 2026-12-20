import type { Page } from "playwright-core";


export const panes = (page: Page) => page.locator("[data-pane-id]");
export const paneOf = (page: Page, sessionId: string) => page.locator(`[data-pane-session="${sessionId}"]`);

export async function palette(page: Page, command: string): Promise<void> {
  await page.keyboard.press("Control+K");
  await page.getByRole("dialog", { name: "Command palette" }).getByText(command, { exact: true }).click();
  await page.getByRole("dialog", { name: "Command palette" }).waitFor({ state: "detached", timeout: 10_000 });
}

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
