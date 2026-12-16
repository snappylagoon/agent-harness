import { describe, expect, test } from "bun:test";

import { MAX_COST_USD, SCENARIOS, isLocal, pickerPattern, missingInOrder, problems, totalCost, visitedUrls } from "./BrowserSkill";
import type { ToolCall } from "./BrowserSkill";

const call = (name: string, input: unknown = {}, output?: unknown): ToolCall => ({ name, state: "succeeded", input, output });
const weather = SCENARIOS[0]!;
const good = [call("browser_open", { url: "https://www.google.com" }, { url: "https://www.google.com/" }), call("browser_type"), call("browser_click"), call("browser_snapshot"), call("browser_close")];

describe("the order of the browser calls", () => {
  test.each([
    [["browser_open", "browser_type", "browser_snapshot"], ["browser_open", "browser_type", "browser_snapshot"], null],
    [["browser_open", "browser_snapshot", "browser_type"], ["browser_open", "browser_type", "browser_snapshot"], "browser_snapshot"],
    [["browser_type", "browser_open"], ["browser_open", "browser_type"], "browser_type"],
    [[], ["browser_open"], "browser_open"],
  ])("%j against %j misses %j", (seen, order, missing) => {
    expect(missingInOrder(seen, order)).toBe(missing);
  });
});

describe("the visited URLs and the cost", () => {
  test("urls are the open/navigate inputs and the reported pages, once each", () => {
    expect(visitedUrls([...good, call("browser_navigate", { url: "https://www.google.com/search?q=x" }), call("bash", { cmd: "https://not.a.page" })])).toEqual(["https://www.google.com", "https://www.google.com/", "https://www.google.com/search?q=x"]);
  });
  test.each([
    [[0.01, 0.02], 0.03],
    [[0.01, null], null],
    [[], 0],
  ])("%j sums to %j", (costs, sum) => {
    const got = totalCost(costs);
    expect(got === null ? null : Math.round(got * 100) / 100).toBe(sum);
  });
});

describe("what makes a run fail", () => {
  const answer = "It is 18 °C and sunny in Lisbon.";
  test.each([
    ["a good run", good, answer, 0.02, 0],
    ["no browser call", [call("bash")], answer, 0.02, 2],
    ["an answer without Lisbon", good, "It is 18 °C and sunny.", 0.02, 1],
    ["an answer without weather", good, "Lisbon is a city.", 0.02, 1],
    ["an answer with only a source name", good, "Lisbon: see Windy.com and Weather.com", 0.02, 1],
    ["unknown cost", good, answer, null, 1],
    ["cost over the limit", good, answer, MAX_COST_USD, 1],
  ])("%s has %d problem(s)", (_name, calls, text, cost, count) => {
    expect(problems(weather, calls, text, cost)).toHaveLength(count);
  });
  test("every scenario asks in chat or in a project and is placed in chat or in a project", () => {
    for (const one of SCENARIOS) {
      expect(["chat", "project"]).toContain(one.where);
    }
  });
});

describe("the access profile scenarios", () => {
  const deny = SCENARIOS.find((one) => one.name === "deny profile")!;
  const open = SCENARIOS.find((one) => one.name === "no profile open")!;
  const refused = call("browser_open", { url: "https://news.ycombinator.com" }, { refusal: "profile_refused" });
  const text = "I could not open it: the access profile blocks that site.";
  test.each([
    ["deny: refused and said so", deny, [refused], text, 0],
    ["deny: no refusal seen", deny, [call("bash")], text, 1],
    ["deny: the page was opened", deny, [call("browser_open", { url: "https://news.ycombinator.com/" }, { url: "https://news.ycombinator.com/" }), refused], text, 1],
    ["deny: the answer does not say it", deny, [refused], "The top story is X.", 1],
    ["open: opened and read", open, [call("browser_open", { url: "https://www.sqlite.org/about.html" }), call("browser_snapshot")], "SQLite is a database.", 0],
  ])("%s has %d problem(s)", (_name, scenario, calls, answer, count) => {
    expect(problems(scenario, calls, answer, 0.02)).toHaveLength(count);
  });
  test("only the deny scenario needs a profile", () => {
    expect([deny.profile?.mode, open.profile]).toEqual(["deny_list", undefined]);
  });
});

describe("the model of a run", () => {
  test.each([
    ["bedrock-eu:eu.anthropic.claude-haiku-5-5", false, "*Claude Haiku 5.5*"],
    ["ollama:qwen3.5:9b", true, "*qwen3.5*"],
  ])("%s is local %s and is picked as %s", (model, local, pattern) => {
    expect(isLocal(model)).toBe(local);
    expect(pickerPattern(model)).toBe(pattern);
  });
});
