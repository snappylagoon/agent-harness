// The pure part of the live browser-skill spec (BrowserSkill.webview2.ts): which scenarios, the order of the browser calls, the URLs a run visited, the
// cost, and the answer. No app, no model: tests/e2e/BrowserSkill.test.ts checks it with tables.
import { browserToolDescriptions } from "@agent-harness/host/browser/Tools";

/** The browser tool names, from the one table that describes them to the model. */
export type BrowserToolName = keyof typeof browserToolDescriptions;
const BROWSER_TOOLS = new Set<string>(Object.keys(browserToolDescriptions));

/** The model of a live run (AWS profile root-dev only; the catalogue is config/profiles/pc-aws-sso). */
export const HAIKU = "bedrock-eu:eu.anthropic.claude-haiku-5-5";
/** The most a scenario may cost, in USD; the spec fails above it and prints the cost either way. */
export const MAX_COST_USD = 1;
/** A model of the local Ollama server: no AWS login, no cost. */
export const isLocal = (model: string): boolean => model.startsWith("ollama:");
/** The model picker's button name for `model` (wildcards): the card name of the hosted model, or the model name of a local one. */
export const pickerPattern = (model: string): string => (isLocal(model) ? `*${model.slice("ollama:".length).split(":")[0]}*` : "*Claude Haiku 5.5*");

export type Where = "chat" | "project";
export type Scenario = {
  readonly name: string;
  readonly where: Where;
  readonly ask: string;
  /** What the person says if the agent made no browser call on its own: the skill is named, the task is the same. */
  readonly nudge: string;
  /** Tool names that must appear in this order (not necessarily next to each other). */
  readonly order: readonly BrowserToolName[];
  /** The final answer must match every pattern. */
  readonly answer: readonly RegExp[];
  /** At least this many distinct URLs must have been visited. */
  readonly minUrls: number;
};

const WEATHER = "What is the weather in Lisbon?";
const WEATHER_NUDGE = "Use your browser-requests skill to answer that from a web page.";
const WEATHER_ANSWER = [/lisbon|lisboa/i, /\d+(\.\d+)?\s*(°|º|degrees|celsius|fahrenheit)/i] as const;

export const SCENARIOS: readonly Scenario[] = [
  { name: "chat weather", where: "chat", ask: WEATHER, nudge: WEATHER_NUDGE, order: ["browser_open", "browser_snapshot"], answer: WEATHER_ANSWER, minUrls: 1 },
  { name: "project weather", where: "project", ask: WEATHER, nudge: WEATHER_NUDGE, order: ["browser_open", "browser_snapshot"], answer: WEATHER_ANSWER, minUrls: 1 },
  {
    name: "chat typed search",
    where: "chat",
    ask: "Use the browser: open https://duckduckgo.com, type 'weather in Lisbon' into the search box, start the search, read the results and tell me the temperature or conditions with the page you read.",
    nudge: "Use your browser-requests skill and do exactly that.",
    order: ["browser_open", "browser_snapshot", "browser_type", "browser_snapshot"],
    answer: WEATHER_ANSWER,
    minUrls: 1,
  },
  {
    name: "chat duckduckgo weather pt",
    where: "chat",
    ask: "Qual é o tempo em lisboa. Usa o browser e o duck duck go",
    nudge: "Use your browser-requests skill and do exactly that.",
    order: ["browser_open", "browser_snapshot"],
    answer: WEATHER_ANSWER,
    minUrls: 1,
  },
  {
    name: "chat research",
    where: "chat",
    ask: "Which year was the 25 de Abril Bridge in Lisbon opened? Use the browser and cite your sources.",
    nudge: "Use your browser-requests skill to answer that, and cite the page you read.",

    order: ["browser_open", "browser_snapshot"],
    answer: [/1966/, /https?:\/\//],
    minUrls: 1,
  },
];

export type ToolCall = { readonly name: string; readonly state: string; readonly input: unknown; readonly output?: unknown };

/** The browser calls of a run, in order. */
export const browserCalls = (calls: readonly ToolCall[]): ToolCall[] => calls.filter((one) => BROWSER_TOOLS.has(one.name));

/** The tool names of `calls`, with consecutive repeats of the same name kept (an order check needs only the first match of each). */
export const names = (calls: readonly ToolCall[]): string[] => calls.map((one) => one.name);

/** The first name of `order` that does not follow its predecessor in `seen` (null when `order` is a subsequence of `seen`). */
export function missingInOrder(seen: readonly string[], order: readonly string[]): string | null {
  let at = 0;
  for (const want of order) {
    const found = seen.indexOf(want, at);
    if (found < 0) {
      return want;
    }
    at = found + 1;
  }
  return null;
}

const URL_AT = /https?:\/\/[^\s"'<>)\]\\]+/g;
/** The distinct URLs a run visited: the `url` of every open/navigate input and of every result (the page the engine reports), in first-seen order. */
export function visitedUrls(calls: readonly ToolCall[]): string[] {
  const urls: string[] = [];
  for (const one of browserCalls(calls)) {
    for (const part of [one.input, one.output]) {
      for (const url of JSON.stringify(part ?? "").match(URL_AT) ?? []) {
        if (!urls.includes(url)) {
          urls.push(url);
        }
      }
    }
  }
  return urls;
}

/** The cost of a run: the sum of the turns' `costUsd`; null while any turn has none (unpriced is never zero). */
export function totalCost(costs: readonly (number | null | undefined)[]): number | null {
  return costs.some((one) => one === null || one === undefined) ? null : costs.reduce<number>((sum, one) => sum + (one as number), 0);
}

/** What is wrong with a finished run, one sentence each; empty when it passes. */
export function problems(scenario: Scenario, calls: readonly ToolCall[], answer: string, cost: number | null): string[] {
  const found: string[] = [];
  const miss = missingInOrder(names(browserCalls(calls)), scenario.order);
  if (miss !== null) {
    found.push(`the browser calls ${names(browserCalls(calls)).join(", ") || "(none)"} do not contain ${scenario.order.join(" then ")} in order (missing ${miss})`);
  }
  for (const pattern of scenario.answer) {
    if (!pattern.test(answer)) {
      found.push(`the answer does not match ${pattern}`);
    }
  }
  if (visitedUrls(calls).length < scenario.minUrls) {
    found.push(`fewer than ${scenario.minUrls} visited URL(s) recorded`);
  }
  if (cost === null) {
    found.push("the cost is unknown (no price for the model)");
  } else if (cost >= MAX_COST_USD) {
    found.push(`the cost ${cost.toFixed(4)} USD is not under ${MAX_COST_USD} USD`);
  }
  return found;
}
