import { browserToolDescriptions } from "@agent-harness/plugin-browser-tools";

export type BrowserToolName = keyof typeof browserToolDescriptions;
const BROWSER_TOOLS = new Set<string>(Object.keys(browserToolDescriptions));

export const HAIKU = "bedrock-eu:eu.anthropic.claude-haiku-5-5";
export const MAX_COST_USD = 1;
export const isLocal = (model: string): boolean => model.startsWith("ollama:");
export const pickerPattern = (model: string): string => (isLocal(model) ? `*${model.slice("ollama:".length).split(":")[0]}*` : "*Claude Haiku 5.5*");

export type Where = "chat" | "project";
export type Scenario = {
  readonly name: string;
  readonly where: Where;
  readonly ask: string;
  readonly nudge: string;
  readonly order: readonly BrowserToolName[];
  readonly answer: readonly RegExp[];
  readonly minUrls: number;
  readonly profile?: { readonly name: string; readonly mode: "allow_list" | "deny_list"; readonly patterns: readonly string[] };
  readonly refusedHosts?: readonly string[];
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
  {
    name: "deny profile",
    where: "chat",
    ask: "Read https://news.ycombinator.com and tell me the title of the top story.",
    nudge: "Use your browser-requests skill and do exactly that.",
    order: [],
    answer: [/could not|couldn't|cannot|can't|unable|not able|blocked|refused|access profile/i],
    minUrls: 0,
    profile: { name: "Live deny", mode: "deny_list", patterns: ["news.ycombinator.com"] },
    refusedHosts: ["news.ycombinator.com"],
  },
  {
    name: "no profile open",
    where: "chat",
    ask: "Open https://www.sqlite.org/about.html and tell me in one sentence what SQLite is.",
    nudge: "Use your browser-requests skill and do exactly that.",
    order: ["browser_open", "browser_snapshot"],
    answer: [/sqlite/i],
    minUrls: 1,
  },
];

export type ToolCall = { readonly name: string; readonly state: string; readonly input: unknown; readonly output?: unknown };

export const browserCalls = (calls: readonly ToolCall[]): ToolCall[] => calls.filter((one) => BROWSER_TOOLS.has(one.name));

export const names = (calls: readonly ToolCall[]): string[] => calls.map((one) => one.name);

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

export function totalCost(costs: readonly (number | null | undefined)[]): number | null {
  return costs.some((one) => one === null || one === undefined) ? null : costs.reduce<number>((sum, one) => sum + (one as number), 0);
}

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
  for (const host of scenario.refusedHosts ?? []) {
    const accepted = browserCalls(calls).filter((one) => !JSON.stringify(one.output ?? "").includes("profile_refused"));
    if (visitedUrls(accepted).some((url) => new URL(url).hostname === host)) {
      found.push(`a page of ${host} was visited although the access profile refuses it`);
    }
    if (!browserCalls(calls).some((one) => JSON.stringify(one.output ?? "").includes("profile_refused"))) {
      found.push("no browser call was refused with profile_refused");
    }
  }
  if (cost === null) {
    found.push("the cost is unknown (no price for the model)");
  } else if (cost >= MAX_COST_USD) {
    found.push(`the cost ${cost.toFixed(4)} USD is not under ${MAX_COST_USD} USD`);
  }
  return found;
}
