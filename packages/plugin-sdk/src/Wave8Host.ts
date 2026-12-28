/** The host supplies its constructors, preserving tool/file identity and isolation. */
export interface Wave8HostBindings {
  readonly HostedTool: typeof import("@agent-harness/agent").HostedTool;
  readonly AiToolUnion: typeof import("@agent-harness/agent").AiToolUnion;
  readonly AiToolFiles: typeof import("@agent-harness/agent").AiToolFiles;
}

function unavailable<T extends new (...args: never[]) => object>(): T {
  return new Proxy(function () {}, {
    construct() { throw new Error("Wave 8 host tools are not configured"); },
    get() { throw new Error("Wave 8 host tools are not configured"); },
  }) as unknown as T;
}

// Preserve the original class names in both the type and value namespaces.
export type HostedTool = import("@agent-harness/agent").HostedTool;
export type AiToolUnion = import("@agent-harness/agent").AiToolUnion;
export type AiToolFiles = import("@agent-harness/agent").AiToolFiles;

export let HostedTool: Wave8HostBindings["HostedTool"] = unavailable();
export let AiToolUnion: Wave8HostBindings["AiToolUnion"] = unavailable();
export let AiToolFiles: Wave8HostBindings["AiToolFiles"] = unavailable();

/** Check [[Construct]] without invoking the supplied constructor or reading its prototype. */
function requireConstructor(value: unknown, name: string): void {
  if (typeof value === "function") {
    try {
      Reflect.construct(new Proxy(value, { construct: () => ({}) }), []);
      return;
    } catch { /* A nonconstructible target cannot acquire [[Construct]] through a proxy. */ }
  }
  throw new TypeError("Wave 8 host " + name + " must be a constructor");
}

/** Call during host bootstrap before loading the Wave 8 plugins. */
export function configureWave8Host(bindings: Wave8HostBindings): void {
  // Read once and validate the complete replacement before publishing any live binding.
  const hostedTool = bindings.HostedTool;
  const aiToolUnion = bindings.AiToolUnion;
  const aiToolFiles = bindings.AiToolFiles;
  requireConstructor(hostedTool, "HostedTool");
  requireConstructor(aiToolUnion, "AiToolUnion");
  requireConstructor(aiToolFiles, "AiToolFiles");
  HostedTool = hostedTool;
  AiToolUnion = aiToolUnion;
  AiToolFiles = aiToolFiles;
}
