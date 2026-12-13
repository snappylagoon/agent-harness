import { isAiToolRuntime, type IAiToolRuntime } from "./Contract";
import { LocalRuntime, declared } from "./Local";
import { AiToolRouter, type AiToolMount } from "./Router";

/**
 * Tools as an agent is given them: functions, runtimes or both, and no word about where they run.
 *
 *     tools: [lookup, writeNote]                                          // functions declared with tool(...)
 *     tools: lookupRuntime                                                // a runtime, as before
 *     tools: [new McpRuntime("github", http(url)), otherRuntime]       // runtimes, each under its own name
 *     tools: { builtin: builtinTools(root), github: new McpRuntime(...) } // named groups
 *
 * `runtimeOf` turns any of them into the one `IAiToolRuntime` the loop holds. A list of functions is one local runtime
 * with the functions' own names. Several groups are an `AiToolRouter`, one `mount___tool` namespace, so a name in the
 * enabled list means the same tool wherever it runs; a runtime that carries a `name` is mounted under it. The agent asks for a tool and gets a result back; nothing else of where it ran reaches
 * it.
 */

/** A runtime, or functions declared with `tool(...)`. */
export type AiToolGroup = IAiToolRuntime | readonly unknown[];
export type AiTools = IAiToolRuntime | readonly unknown[] | Readonly<Record<string, AiToolGroup>>;

function nameOf(runtime: IAiToolRuntime): string {
  const name = runtime.name;
  if (typeof name !== "string" || !name) {
    throw new Error(`${runtime.constructor.name} has no name to mount it under: use tools: { name: runtime }`);
  }
  return name;
}

function mount(name: string, group: AiToolGroup): AiToolMount {
  if (isAiToolRuntime(group)) {
    return { name, runtime: group };
  }
  return { name, runtime: LocalRuntime.of(...group) };
}

/** The one runtime for what an agent was given, or `null` for none. */
export function runtimeOf(tools: AiTools | null | undefined): IAiToolRuntime | null {
  if (tools === null || tools === undefined) {
    return null;
  }
  if (isAiToolRuntime(tools)) {
    return tools;
  }
  if (!Array.isArray(tools)) {
    const groups = tools as Readonly<Record<string, AiToolGroup>>;
    return new AiToolRouter(Object.entries(groups).map(([name, group]) => mount(name, group)));
  }
  const items: readonly unknown[] = tools;
  if (items.length === 0) {
    return null;
  }
  if (items.every((item) => declared(item))) {
    return LocalRuntime.of(...items);
  }
  if (items.every((item) => isAiToolRuntime(item))) {
    const runtimes = items as readonly IAiToolRuntime[];
    return new AiToolRouter(runtimes.map((runtime) => mount(nameOf(runtime), runtime)));
  }
  throw new Error(
    "tools are functions declared with tool(...), or runtimes, but not both in one list: name the groups, " +
      "tools: { local: [lookup], github: githubRuntime }",
  );
}
