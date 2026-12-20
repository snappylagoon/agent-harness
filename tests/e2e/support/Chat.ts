import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import type { Page } from "playwright-core";

import { waitFor } from "./Process";

export async function sendMessage(page: Page, text: string): Promise<void> {
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

export type AskSeen = { readonly tool: string; readonly text: string };

export async function approveAsk(page: Page, timeoutMs: number = 60_000): Promise<AskSeen> {
  const card = page.locator('[data-ask="approval"]').first();
  await card.waitFor({ state: "visible", timeout: timeoutMs });
  const label = (await card.getAttribute("aria-label")) ?? "";
  const text = (await card.innerText()).trim();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  return { tool: label.replace(/^Approval for /, ""), text };
}

export async function waitForAssistantText(page: Page, text: string, timeoutMs: number = 60_000): Promise<void> {
  await waitFor(async () => (await page.locator("body").innerText()).includes(text), timeoutMs, `assistant text "${text}"`, 300);
}

export async function reload(page: Page, timeoutMs: number = 60_000): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: timeoutMs });
}

export type AxeDigest = {
  readonly violations: readonly string[];
  readonly structure: readonly string[];
};

let axeSource: string | null = null;
function axeCoreSource(): string {
  if (axeSource === null) {
    axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  }
  return axeSource;
}

export async function axeSnapshot(page: Page): Promise<AxeDigest> {
  await page.evaluate(axeCoreSource());
  return await page.evaluate<AxeDigest>(`(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    const structure = [...document.body.querySelectorAll("*")]
      .filter((one) => one.tagName !== "SCRIPT" && one.tagName !== "STYLE")
      .map((one) => one.tagName.toLowerCase() + "|" + (one.getAttribute("role") ?? "") + "|" + (one.getAttribute("aria-label") ?? ""));
    return { violations: result.violations.map((one) => one.id + ":" + one.nodes.length).sort(), structure };
  })()`);
}
