import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/** Inspects the actual paid fixture instruction without importing/starting its Engine. No model or native proof. */
test("full acceptance user task explicitly orders a separate same-URL navigation before observation", () => {
  const source = readFileSync(new URL("../fixtures/browser-acceptance/Engine.ts", import.meta.url), "utf8");
  const task = source.match(/host\.generate\(\{ caller, sessionId: session\.id, message: `([^`]+)`/u)?.[1];
  expect(task).toBeDefined();
  expect(task).toMatch(/browser_open[\s\S]+page_id and ready page_epoch[\s\S]+browser_navigate[\s\S]+observed expected_page_epoch[\s\S]+exact same fixture URL[\s\S]+before browser_snapshot or input/u);
  expect(source).toContain('const required = ["open", "navigate", "snapshot", "type", "click", "screenshot", "close"]');
});
