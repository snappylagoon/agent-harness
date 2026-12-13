// Helpers over a Playwright page of the app's chat screen. Selectors are roles and labels the app already has.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import type { Page } from "playwright-core";

import { waitFor } from "./Process";

/** Type `text` in the composer (textarea labelled "Message") and send it with the Send button. */
export async function sendMessage(page: Page, text: string): Promise<void> {
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** What the approval card showed: its visible text (title, description, the tool and its input) for the spec to assert on. */
export type AskSeen = { readonly tool: string; readonly text: string };

/** Wait for an approval card, read it, click Approve. The `text` carries what the card says (the mode or reason when the host names one). */
export async function approveAsk(page: Page, timeoutMs: number = 60_000): Promise<AskSeen> {
  const card = page.locator('[data-ask="approval"]').first();
  await card.waitFor({ state: "visible", timeout: timeoutMs });
  const label = (await card.getAttribute("aria-label")) ?? "";
  const text = (await card.innerText()).trim();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  return { tool: label.replace(/^Approval for /, ""), text };
}

/** Wait until some assistant text on the page contains `text`. Throws `STALE: ...` after the timeout. */
export async function waitForAssistantText(page: Page, text: string, timeoutMs: number = 60_000): Promise<void> {
  await waitFor(async () => (await page.locator("body").innerText()).includes(text), timeoutMs, `assistant text "${text}"`, 300);
}

/** Reload the page and wait until the composer is back (the app reconnects to the engine). */
export async function reload(page: Page, timeoutMs: number = 60_000): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  // the dock may show several composers (one per chat pane): the first one is enough to know the app is back
  await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: timeoutMs });
}

export type AxeDigest = {
  /** Rule ids with the number of nodes each one flags, sorted. */
  readonly violations: readonly string[];
  /** The tag, role and aria-label of every element of the body, in document order: the structure, not the text. */
  readonly structure: readonly string[];
};

let axeSource: string | null = null;
function axeCoreSource(): string {
  if (axeSource === null) {
    // the same package tests/app/AxeUi.tsx imports (`axe-core`), read from node_modules and run in the page
    axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  }
  return axeSource;
}

/** Inject axe-core and return a digest comparable with `toEqual`: the violations of the WCAG 2 A and AA rules, and the DOM structure. */
export async function axeSnapshot(page: Page): Promise<AxeDigest> {
  await page.evaluate(axeCoreSource());
  // a string, not a function: the test project's tsconfig has no DOM lib
  return await page.evaluate<AxeDigest>(`(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    const structure = [...document.body.querySelectorAll("*")]
      .filter((one) => one.tagName !== "SCRIPT" && one.tagName !== "STYLE")
      .map((one) => one.tagName.toLowerCase() + "|" + (one.getAttribute("role") ?? "") + "|" + (one.getAttribute("aria-label") ?? ""));
    return { violations: result.violations.map((one) => one.id + ":" + one.nodes.length).sort(), structure };
  })()`);
}
