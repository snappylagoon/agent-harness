import { describe, expect, test } from "bun:test";

import plugin from "./src/index.ts";

type HookRow = {
  readonly id: string;
  readonly entry: {
    readonly event: string;
    readonly kind: string;
    readonly matcher?: string | readonly string[] | null;
    readonly failure?: string;
    readonly handler: (payload: Record<string, unknown>) => unknown;
  };
};

/** A throwaway in-memory context: no host, no kernel, no files. */
function mount(options: { readonly blockedText?: string } = {}) {
  const hooks: HookRow[] = [];
  const disposers: (() => void)[] = [];
  const ctx = {
    fiber: { entry: { id: "example" } },
    hooks: {
      register(id: string, entry: HookRow["entry"]) {
        hooks.push({ id, entry });
        return () => {
          const at = hooks.findIndex((hook) => hook.id === id);
          if (at >= 0) {
            hooks.splice(at, 1);
          }
        };
      },
    },
    effect(callback: () => () => void) {
      disposers.push(callback());
    },
  };
  void plugin.apply(ctx as never, options);
  return {
    hooks,
    dispose: () => {
      for (const stop of disposers.splice(0).reverse()) {
        stop();
      }
    },
  };
}

describe("example plugin", () => {
  test("declares the manifest identity, hooks injection and hooks_gate capability", () => {
    expect(plugin.name).toBe("example");
    expect(plugin.inject).toEqual(["hooks"]);
    expect(plugin.capabilities).toEqual(["hooks_gate"]);
  });

  test("apply registers the bash pre_tool_use gate and disposal removes it", () => {
    const mounted = mount();
    expect(mounted.hooks).toHaveLength(1);
    expect(mounted.hooks[0]?.id).toBe("plugin:example:example-guard");
    expect(mounted.hooks[0]?.entry).toMatchObject({
      event: "pre_tool_use",
      kind: "gate",
      matcher: "bash",
      failure: "closed",
    });
    mounted.dispose();
    expect(mounted.hooks).toEqual([]);
  });

  test.each([
    {
      label: "blocks the default pattern",
      options: {},
      payload: { tool_input: { command: "rm -rf build" } },
      expected: { decision: "block", reason: 'example plugin blocked "rm -rf"' },
    },
    {
      label: "leaves another command alone",
      options: {},
      payload: { tool_input: { command: "bun test" } },
      expected: undefined,
    },
    {
      label: "ignores a payload without a command string",
      options: {},
      payload: { tool_input: {} },
      expected: undefined,
    },
    {
      label: "uses options.blockedText",
      options: { blockedText: "DROP TABLE" },
      payload: { tool_input: { command: "psql -c 'DROP TABLE notes'" } },
      expected: { decision: "block", reason: 'example plugin blocked "DROP TABLE"' },
    },
    {
      label: "does not keep the default when blockedText changes",
      options: { blockedText: "DROP TABLE" },
      payload: { tool_input: { command: "rm -rf build" } },
      expected: undefined,
    },
  ])("gate handler $label", ({ options, payload, expected }) => {
    const mounted = mount(options);
    expect(mounted.hooks[0]?.entry.handler(payload)).toEqual(expected);
    mounted.dispose();
  });
});
