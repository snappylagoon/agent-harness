import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { AI_AGENT_EVENT_KINDS } from "@agent-harness/agent/events/Kinds";
import {
  HOOK_BASE_SHAPE,
  HOOK_EVENTS,
  HOOK_EVENT_ALIASES,
  HOOK_EVENT_NAMES,
  HookCapability,
  HookEvent,
  HookStatus,
  hookEventCounts,
  hookEventName,
} from "@agent-harness/agent/hooks/index";
import type { HookEventDescriptor } from "@agent-harness/agent/hooks/index";

const EVENTS_DIR = join(import.meta.dir, "..", "..", "packages", "agent", "src", "hooks", "events");
const files = readdirSync(EVENTS_DIR).filter((file) => file.endsWith(".ts") && file !== "index.ts").map((file) => file.slice(0, -3));
const descriptors: readonly HookEventDescriptor[] = HOOK_EVENT_NAMES.map((name) => HOOK_EVENTS[name]);
const shapeOf = (descriptor: HookEventDescriptor): Record<string, unknown> => (descriptor.schema as unknown as { shape: Record<string, unknown> }).shape;

describe("the hook catalogue guard", () => {
  test("every event has one file, named like its PascalCase key, and the registry lists exactly those files", () => {
    expect(files.sort()).toEqual(Object.keys(HookEvent).sort());
    for (const [key, name] of Object.entries(HookEvent)) {
      expect(HOOK_EVENTS[name].name).toBe(name);
      expect(files).toContain(key);
    }
  });

  test("37 wire names, each spelled once and in snake_case", () => {
    expect(HOOK_EVENT_NAMES).toHaveLength(37);
    expect(new Set(HOOK_EVENT_NAMES).size).toBe(37);
    for (const name of HOOK_EVENT_NAMES) {
      expect(name).toMatch(/^[a-z]+(_[a-z]+)*$/);
    }
    expect(descriptors.map((descriptor) => descriptor.name)).toEqual([...HOOK_EVENT_NAMES]);
  });

  test("the aliases are the PascalCase keys, one per name, and nothing else is accepted", () => {
    expect(Object.keys(HOOK_EVENT_ALIASES)).toHaveLength(37);
    for (const alias of Object.keys(HOOK_EVENT_ALIASES)) {
      expect(alias).toMatch(/^[A-Z][A-Za-z]+$/);
    }
    expect(new Set(Object.values(HOOK_EVENT_ALIASES)).size).toBe(37);
  });

  test.each<[string, string | null]>([
    ["PreToolUse", "pre_tool_use"],
    ["pre_tool_use", "pre_tool_use"],
    ["PostToolUseFailure", "post_tool_use_failure"],
    ["UserPromptSubmit", "user_prompt_submit"],
    ["WorktreeRemove", "worktree_remove"],
    ["preToolUse", null],
    ["PRE_TOOL_USE", null],
    ["nope", null],
  ])("input %s parses to %s", (input, expected) => {
    expect<string | null>(hookEventName(input)).toBe(expected);
  });

  test("three events are reserved and the other 34 are emitted", () => {
    const counts = hookEventCounts();
    expect(counts.reserved).toBe(3);
    expect(counts.emitted).toBe(34);
    expect(counts.pending).toBe(0);
  });

  test("the three reserved events are the ones that never fire here", () => {
    const reserved = descriptors.filter((descriptor) => descriptor.status === HookStatus.Reserved).map((descriptor) => descriptor.name);
    expect(reserved.sort()).toEqual(["cwd_changed", "directory_added", "teammate_idle"]);
  });

  test("six guardrail gates and everything else observe", () => {
    const gates = Object.fromEntries(descriptors.filter((descriptor) => descriptor.capability !== HookCapability.Observe).map((descriptor) => [descriptor.name, descriptor.capability]));
    expect(gates).toEqual({
      user_prompt_submit: HookCapability.GateModify,
      pre_tool_use: HookCapability.GateModify,
      permission_request: HookCapability.GateAnswer,
      post_tool_use: HookCapability.GateModify,
      stop: HookCapability.GateBlock,
      subagent_stop: HookCapability.GateBlock,
    });
  });
});

describe.each(descriptors.map((descriptor) => [descriptor.name, descriptor] as const))("the descriptor of %s", (_name, descriptor) => {
  test("its payload carries the base fields and its event name, and refuses a field it does not know", () => {
    const shape = shapeOf(descriptor);
    for (const field of ["event", ...Object.keys(HOOK_BASE_SHAPE)]) {
      expect(Object.keys(shape)).toContain(field);
    }
    expect(descriptor.schema.safeParse({ unknown_field: 1 }).success).toBe(false);
  });

  test("its matcher field and the fields it modifies are fields of the payload", () => {
    const fields = Object.keys(shapeOf(descriptor));
    for (const field of [descriptor.matcherField, descriptor.modifies.input, descriptor.modifies.output]) {
      if (field !== null) {
        expect(fields).toContain(field);
      }
    }
    if (descriptor.capability !== HookCapability.GateModify) {
      expect(descriptor.modifies).toEqual({ input: null, output: null });
    }
  });

  test("its source names real loop event kinds, and an emitted event with kinds can read them", () => {
    for (const kind of descriptor.source.kinds) {
      expect(AI_AGENT_EVENT_KINDS.has(kind)).toBe(true);
    }
    if (descriptor.status === HookStatus.Emitted && descriptor.source.kinds.length > 0) {
      expect(descriptor.fromLoop).toBeDefined();
    }
    if (descriptor.status !== HookStatus.Emitted) {
      expect(descriptor.source.kinds).toEqual([]);
      expect(descriptor.source.place).not.toBeNull();
    }
  });
});
