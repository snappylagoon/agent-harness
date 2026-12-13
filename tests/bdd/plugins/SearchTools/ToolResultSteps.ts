import { expect } from "bun:test";

import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import type { StepRegistry } from "../../Gherkin";

/** The last tool call of a scenario: its outcome, and its output as JSON (null for a failure or an output with no body). */
export type Called = { readonly outcome: AiToolOutcome; readonly json: unknown };

/** What the result steps need of a world: the last call, and the substitution of `$name` in a feature's text. */
export type ToolCallWorld = {
  called: Called | null;
  fill(text: string): string;
  specOf(tenant: string, tool: string): Promise<Record<string, unknown>>;
};

/** The body of a tool's output: after the first blank line. */
export function parsed(output: string): unknown {
  const start = output.indexOf("\n\n");
  return start < 0 ? null : JSON.parse(output.slice(start + 2));
}

export function calledOf(world: ToolCallWorld): Called {
  if (world.called === null) {
    throw new Error("no tool was called: add 'When \"ann\" of tenant \"acme\" calls \"session_search\" with'");
  }
  return world.called;
}

/** The value at a dotted path of the last result. */
export function resultAt(world: ToolCallWorld, path: string): unknown {
  let node: unknown = calledOf(world).json;
  for (const key of path === "" ? [] : path.split(".")) {
    node = node === null || node === undefined ? undefined : (node as Record<string, unknown>)[key];
  }
  return node;
}

/** The text of the last result: empty for a failure. */
export function outputOf(world: ToolCallWorld): string {
  const outcome = calledOf(world).outcome;
  return outcome.kind === "completed" ? outcome.output : "";
}

/** The `enum` values the `mode` property of a tool's input schema offers. */
export function modesOf(schema: Record<string, unknown>): string[] {
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (typeof node === "object" && node !== null) {
      const record = node as Record<string, unknown>;
      if (Array.isArray(record["enum"])) {
        found.push(...(record["enum"] as string[]));
      }
      Object.values(record).forEach(walk);
    }
  };
  walk((schema["properties"] as Record<string, unknown>)["mode"]);
  return found;
}

/** The steps that read the last tool call, for every world that keeps one: written once, registered on each registry. */
export function registerToolResultSteps<W extends ToolCallWorld>(steps: StepRegistry<W>): void {
  steps.step("the call completed", (world: W) => {
    const outcome = calledOf(world).outcome;
    expect(outcome.kind === "failed" ? `failed ${outcome.error.code}: ${outcome.error.message}` : outcome.kind).toBe("completed");
  });

  steps.step("the call failed with {string}", (world: W, code: string) => {
    const outcome = calledOf(world).outcome;
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" ? outcome.error.code : "").toBe(code);
  });

  steps.step("the failure says {string}", (world: W, part: string) => {
    const outcome = calledOf(world).outcome;
    expect(outcome.kind === "failed" ? outcome.error.message : "").toContain(part);
  });

  steps.step("the result at {string} is {string}", (world: W, path: string, expected: string) => {
    expect(String(resultAt(world, path))).toBe(expected);
  });

  steps.step("the result at {string} has {int} items", (world: W, path: string, count: number) => {
    expect((resultAt(world, path) as unknown[]).length).toBe(count);
  });

  steps.step("the result at {string} is left out", (world: W, path: string) => {
    expect(resultAt(world, path)).toBeUndefined();
  });

  steps.step("the result at {string} is not null", (world: W, path: string) => {
    expect(resultAt(world, path)).not.toBeNull();
    expect(resultAt(world, path)).not.toBeUndefined();
  });

  steps.step("the result lists each {string} of {string} as {string}", (world: W, field: string, path: string, expected: string) => {
    expect((resultAt(world, path) as Record<string, unknown>[]).map((item) => String(item[field])).join(", ")).toBe(expected);
  });

  steps.step("the result text contains {string}", (world: W, part: string) => {
    expect(outputOf(world)).toContain(world.fill(part));
  });

  steps.step("the result text does not contain {string}", (world: W, part: string) => {
    expect(outputOf(world)).not.toContain(world.fill(part));
  });

  steps.step("the tool {string} of tenant {string} lists the modes {string}", async (world: W, tool: string, tenant: string, modes: string) => {
    expect(modesOf(await world.specOf(world.fill(tenant), tool)).join(", ")).toBe(modes);
  });
}
