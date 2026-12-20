import { isAiToolRuntime, type IAiToolRuntime } from "./Contract";
import { LocalRuntime, declared } from "./Local";
import { AiToolRouter, type AiToolMount } from "./Router";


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
