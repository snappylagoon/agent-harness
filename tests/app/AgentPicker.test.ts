import { describe, expect, test } from "bun:test";

import { disabledReason, missingText, originLabel } from "@agent-harness/app/features/chat/AgentPicker";
import type { AgentRow } from "@agent-harness/app/features/chat/AgentPicker";


const none = { skills: [], mcp: [], tools: [] };
const row = (id: string, name: string, missing: AgentRow["missing"] = none) => ({ id, name, missing }) as AgentRow;

describe("agent picker rows", () => {
  test.each([
    ["shipped", "shipped"],
    ["user", "user"],
    ["bundle:acme", "bundle acme"],
    ["claude", "Claude Code"],
    ["dsh", "DeepSeek Harness"],
    ["agents", "Agents"],
    ["codex", "Codex"],
    ["antigravity", "Antigravity"],
  ])("origin %s is shown as %s", (origin, shown) => {
    expect(originLabel(origin)).toBe(shown);
  });

  test.each([
    [none, "", null],
    [{ ...none, mcp: ["github"] }, "MCP servers github", "Missing on this machine: MCP servers github"],
    [{ skills: ["a", "b"], mcp: ["c"], tools: ["d"] }, "skills a, b; MCP servers c; tools d", "Missing on this machine: skills a, b; MCP servers c; tools d"],
  ])("what is missing %#: the text and the reason the row is off", (missing, text, reason) => {
    expect(missingText(missing)).toBe(text);
    expect(disabledReason(row("x", "x", missing))).toBe(reason);
  });
});
