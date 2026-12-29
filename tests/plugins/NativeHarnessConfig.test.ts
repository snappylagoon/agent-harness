import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { bootHarness } from "@agent-harness/kernel";
import codex from "@agent-harness/plugin-harnesses/Codex";
import antigravity from "@agent-harness/plugin-harnesses/Antigravity";
import grok from "@agent-harness/plugin-harnesses/Grok";
import claude from "@agent-harness/plugin-harnesses/ClaudeCode";
import pi from "@agent-harness/plugin-harnesses/Pi";

import { nativeHarnessStateDir } from "../../plugins/harnesses/src/Support";

const nativeRoot = resolve("work", "app-data", "harness-sessions");
const nativeScope = { agentHarnessSessionId: "session-1", agentHarnessTimelineId: "timeline-1" };
const explicitScope = resolve("work", "explicit-state");

test.each<{
  name: string;
  options: Record<string, unknown>;
  root: string | undefined;
  expected: string | null;
}>([
  { name: "canonical harness alias", options: nativeScope, root: nativeRoot, expected: join(nativeRoot, "session-1", "timeline-1", "claude_code") },
  { name: "camel explicit override", options: { ...nativeScope, stateDir: explicitScope }, root: nativeRoot, expected: explicitScope },
  { name: "snake explicit override without scope or root", options: { state_dir: explicitScope }, root: undefined, expected: explicitScope },
  { name: "camel override precedence", options: { stateDir: explicitScope, state_dir: "ignored" }, root: nativeRoot, expected: explicitScope },
  { name: "empty explicit override uses scoped root", options: { ...nativeScope, stateDir: "" }, root: nativeRoot, expected: join(nativeRoot, "session-1", "timeline-1", "claude_code") },
  { name: "missing root", options: nativeScope, root: undefined, expected: null },
  { name: "empty root", options: nativeScope, root: "", expected: null },
  { name: "missing session", options: { agentHarnessTimelineId: "timeline-1" }, root: nativeRoot, expected: null },
  { name: "missing timeline", options: { agentHarnessSessionId: "session-1" }, root: nativeRoot, expected: null },
  { name: "empty session", options: { ...nativeScope, agentHarnessSessionId: "" }, root: nativeRoot, expected: null },
  { name: "empty timeline", options: { ...nativeScope, agentHarnessTimelineId: "" }, root: nativeRoot, expected: null },
  { name: "session traversal", options: { ...nativeScope, agentHarnessSessionId: "../escape" }, root: nativeRoot, expected: null },
  { name: "timeline traversal", options: { ...nativeScope, agentHarnessTimelineId: "../escape" }, root: nativeRoot, expected: null },
  { name: "Windows separator", options: { ...nativeScope, agentHarnessTimelineId: "branch" + String.fromCharCode(92) + "child" }, root: nativeRoot, expected: null },
  { name: "non-string identity", options: { ...nativeScope, agentHarnessSessionId: 7 }, root: nativeRoot, expected: null },
])("native harness state directory: $name", ({ options, root, expected }) => {
  expect(nativeHarnessStateDir(options, { stateDir: root }, "claude-code")).toBe(expected);
});


test("Codex account plugin preserves the explicitly selected native home", async () => {
  const kernel = await bootHarness({ plugins: [] });
  try {
    await kernel.root.plugin(codex, { command: ["codex"], allowAmbientLogin: true });
    const home = join(tmpdir(), "issue20-account-home");
    const scope = join(tmpdir(), "issue20-scope");
    const harness = await kernel.root.harnesses.require("codex").factory({ cwd: ".", model: "gpt-6", stateDir: scope, resume: "native-id", resumeCwd: ".", env: { CODEX_HOME: home } }) as unknown as { env: Record<string, string>; stateDir: string; options: Record<string, unknown> };
    expect(harness.env.CODEX_HOME).toBe(home);
    expect(harness.stateDir).toBe(resolve(scope));
    // Native availability is checked against the final child environment at invocation time.
    expect(harness.options.resume).toBe("native-id");
  } finally { await kernel.dispose(); }
});

test.each([
  { id: "antigravity", plugin: antigravity },
  { id: "grok", plugin: grok },
])("$id plugin forwards scope and resume cwd to ACP without altering its account home", async ({ id, plugin }) => {
  const kernel = await bootHarness({ plugins: [] });
  try {
    await kernel.root.plugin(plugin, { command: ["stub"], allowAmbientLogin: true });
    const harness = await kernel.root.harnesses.require(id).factory({ cwd: ".", state_dir: "private-scope", resume: "native-id", resume_cwd: "original-cwd" }) as unknown as { config: { stateDir: string; options: Record<string, unknown> } };
    expect(harness.config.stateDir).toBe("private-scope");
    expect(harness.config.options).toEqual({ resume: "native-id", resumeCwd: "original-cwd" });
  } finally { await kernel.dispose(); }
});


test.each([
  { id: "claude_code", plugin: claude },
  { id: "codex", plugin: codex },
  { id: "pi", plugin: pi },
  { id: "antigravity", plugin: antigravity },
  { id: "grok", plugin: grok },
])("$id plugin isolates native state by session and timeline and forwards handoff options", async ({ id, plugin }) => {
  const kernel = await bootHarness({ plugins: [] });
  try {
    const root = resolve("work", "app-data", "harness-sessions");
    const cwd = resolve("work", "repo");
    await kernel.root.plugin(plugin, { command: ["stub"], allowAmbientLogin: true, stateDir: root });
    const factory = kernel.root.harnesses.require(id).factory;
    for (const [session, timeline] of [["session-1", "timeline-1"], ["session-1", "timeline-2"], ["session-2", "timeline-1"]]) {
      const harness = await factory({
        cwd, agentHarnessSessionId: session, agentHarnessTimelineId: timeline,
        resume: "native-id", resumeCwd: cwd, replayHistory: true, replayFromMessageId: "message-7",
      }) as unknown as { stateDir?: string; options?: Record<string, unknown>; config?: { stateDir: string; options: Record<string, unknown> } };
      const config = harness.config ?? harness;
      expect(config.stateDir).toBe(join(root, session!, timeline!, id));
      expect(config.options).toMatchObject({ resume: "native-id", replayHistory: true, replayFromMessageId: "message-7" });
    }
    const unscoped = await factory({ cwd }) as unknown as { stateDir?: string | null; config?: { stateDir?: string | null } };
    expect((unscoped.config ?? unscoped).stateDir).toBeNull();
  } finally { await kernel.dispose(); }
});
