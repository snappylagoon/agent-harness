import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Locator } from "playwright-core";

const origin = process.argv[2] ?? "http://127.0.0.1:1420";
const output = process.argv[3] ?? "work/agent-tool-rows";
const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await chromium.launch({ executablePath: edge, channel: "msedge", timeout: 15_000 });
const started = performance.now();

async function checkNeutral(rows: Locator, count: number): Promise<void> {
  await rows.first().waitFor({ timeout: 45_000 });
  const styles = await rows.evaluateAll((elements) => {
    const reference = document.createElement("span");
    reference.style.color = "var(--muted-foreground)";
    document.body.append(reference);
    const neutral = getComputedStyle(reference).color;
    reference.remove();
    return elements.map((row) => {
      const label = row.querySelector("[data-slot=trace-title]") ?? row.querySelector(":scope > span:last-of-type");
      const icons = Array.from(row.querySelectorAll("svg"));
      return {
        neutral,
        label: label?.textContent,
        color: label === null ? null : getComputedStyle(label).color,
        icons: icons.map((icon) => ({ color: getComputedStyle(icon).color, stroke: getComputedStyle(icon).stroke })),
      };
    });
  });
  assert.equal(styles.length, count);
  for (const style of styles) {
    assert.equal(style.color, style.neutral, style.label ?? "missing row label");
    assert.ok(style.icons.length, style.label);
    for (const icon of style.icons) {
      assert.equal(icon.color, style.neutral, style.label);
      assert.equal(icon.stroke, style.neutral, style.label);
    }
  }
}

async function checkHeaderToggle(trigger: Locator, details: Locator): Promise<void> {
  const rowWidth = await trigger.locator("..").evaluate((node) => node.getBoundingClientRect().width);
  const labelWidth = await trigger.locator("[data-slot=trace-line]").evaluate((node) => node.getBoundingClientRect().width);
  const position = { x: rowWidth - 8, y: 8 };
  assert.ok(position.x > labelWidth);
  await trigger.click({ position });
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  await details.waitFor();
  await trigger.click({ position });
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
}

try {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(9_000);
  const open = async (fixture: string, theme: string, flags = "") => {
    console.log(`OPEN ${fixture} (${theme}) ${flags}`);
    await page.goto(`${origin}/work-fixture.html?only=${fixture}&theme=${theme}${flags}`, { waitUntil: "commit", timeout: 15_000 });
    await page.mouse.move(0, 0);
  };
  const proof = async (name: string, theme: string) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(output, `${name}-${theme}.png`), animations: "disabled" });
    console.log(`PASS ${name} (${theme}) ${((performance.now() - started) / 1000).toFixed(1)}s`);
  };
  for (const theme of ["light", "dark"]) {
    for (const live of [false, true]) {
      await open("agentTools", theme, live ? "&live" : "");
      const rows = page.locator("[data-tool^=agent_] [data-slot=trace-line], [data-slot=subagent-row] [data-slot=trace-line]");
      await checkNeutral(rows, 6);
      assert.deepEqual(await rows.locator("[data-slot=trace-title]").allTextContents(), [
        "Starting Builder", "Start Explorer", "Start Reviewer", "Send message to Builder", "Wait for agent session", "Ask parent agent",
      ]);
      const drawers = page.locator("[data-slot=work-drawer-trigger]");
      assert.deepEqual(await drawers.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-expanded"))), ["false", "false"]);
      assert.equal(await rows.evaluateAll((nodes) => nodes.some((node) => node.closest("[data-slot=work-drawer-content]") !== null)), false);
      if (!live) {
        await page.getByRole("button", { name: "Starting Builder" }).click();
        const builder = page.locator("[data-slot=subagent-row][data-session=s2]");
        await builder.getByRole("heading", { name: "Prepare the transcript update" }).waitFor();
        await builder.getByText("Issue #12").waitFor();
        assert.equal(await builder.locator("pre").count(), 0);
        await page.getByText("Message from Explorer").waitFor();
        await page.getByRole("button", { name: "Start Reviewer" }).click();
        await page.getByText("The reviewer was unavailable.").waitFor();
        for (const [label, output] of [
          ["Send message to Builder", "Sent to s2."],
          ["Wait for agent session", "Session state: done."],
          ["Ask parent agent", "Sent. The answer arrives as a message from your parent."],
        ] as const) {
          await checkHeaderToggle(page.getByRole("button", { name: label }), page.getByText(output, { exact: true }));
        }
        await drawers.first().click();
        const bash = page.locator("[data-tool=bash]").first();
        await checkHeaderToggle(bash.locator("[data-slot=trace-collapsible-trigger]"), bash.getByText("$ git status", { exact: true }));
        await drawers.first().click();
      }
      await proof(live ? "pending-and-running" : "linked-and-failed", theme);
      if (!live) {
        await page.getByRole("button", { name: "Open sub-agent chat" }).click();
        assert.equal(new URL(page.url()).hash, "#/sessions/s2");
      }
    }
    for (const expanded of [true, false]) {
      await open("agentTools", theme, "&live&launchGroup");
      const group = (count: number, open: boolean) => page.getByRole("button", { name: new RegExp(`^Started ${count} subagents`), expanded: open });
      const explorer = page.locator("[data-slot=subagent-row][data-session=s3]");
      await group(2, false).click();
      if (!expanded) {
        await explorer.getByRole("button", { name: "Starting Explorer" }).click();
        await explorer.getByText("Find the transcript grouping rules").waitFor();
        await group(2, true).click();
      }
      const choice = expanded ? "open" : "collapsed";
      await group(2, expanded).waitFor();
      await proof(`group-${choice}-before`, theme);

      await page.getByRole("button", { name: "Deliver Builder handle" }).click();
      await group(3, expanded).waitFor();
      const links = page.getByRole("button", { name: "Open sub-agent chat" });
      assert.equal(await links.count(), expanded ? 3 : 0);
      await proof(`group-${choice}-after`, theme);

      if (!expanded) {
        await group(3, false).click();
        await explorer.getByText("Find the transcript grouping rules").waitFor();
      }
      const rows = page.locator("[data-slot=subagent-row]");
      assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-session"))), ["s2", "s3", "s4"]);
      await explorer.getByRole("button", { name: "Open sub-agent chat" }).click();
      assert.equal(new URL(page.url()).hash, "#/sessions/s3");
    }
    await open("agentReport", theme);
    await checkNeutral(page.locator("[data-phase=message][data-slot=trace-line]"), 1);
    await page.getByText("Review finished. The session link opens the child chat.").waitFor();
    await proof("report", theme);
    await open("agentQuestion", theme);
    await checkNeutral(page.locator("[data-phase=question] [data-slot=agent-message-header]"), 1);
    await page.getByText("Which transcript should I review?").waitFor();
    await proof("question", theme);
  }
} finally {
  await browser.close();
}
