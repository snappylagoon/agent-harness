import { expect, test } from "bun:test";
import { resolve } from "node:path";

import { AiHarnessRegistry, CliHarness } from "@agent-harness/agent/Authoring";
import { registerHarnesses } from "@agent-harness/harnesses";

test.each([
  { name: "claude_code", aliases: false, replayHistory: true, replayFromMessageId: "message-7" },
  { name: "pi", aliases: false, replayHistory: true, replayFromMessageId: "message-7" },
  { name: "codex", aliases: false, replayHistory: true, replayFromMessageId: "message-7" },
  { name: "claude_code", aliases: true, replayHistory: false, replayFromMessageId: null },
  { name: "pi", aliases: true, replayHistory: false, replayFromMessageId: null },
  { name: "codex", aliases: true, replayHistory: false, replayFromMessageId: null },
])("$name direct builder preserves native-session scope and replay watermarks (aliases: $aliases)", ({ name, aliases, replayHistory, replayFromMessageId }) => {
  const stateDir = resolve("work", "private-harness-state", "session-1", "timeline-1", name);
  const harness = registerHarnesses(new AiHarnessRegistry()).build(name, {
    cwd: resolve("work", "repo"),
    model: "test:model",
    agentHarnessSessionId: "session-1",
    agentHarnessTimelineId: "timeline-1",
    [aliases ? "state_dir" : "stateDir"]: stateDir,
    [aliases ? "session_id" : "sessionId"]: "native-session-1",
    resume: "native-session-1",
    [aliases ? "resume_cwd" : "resumeCwd"]: resolve("work", "repo"),
    replayHistory,
    replayFromMessageId,
  });
  expect(harness).toBeInstanceOf(CliHarness);
  const cli = harness as CliHarness;
  expect(cli.stateDir).toBe(stateDir);
  expect(cli.options).toMatchObject({
    agentHarnessSessionId: "session-1",
    agentHarnessTimelineId: "timeline-1",
    sessionId: "native-session-1",
    resume: "native-session-1",
    replayHistory,
    replayFromMessageId,
  });
});

test.each(["claude_code", "pi", "codex"])("%s direct builder refuses a resume when its original cwd differs", (name) => {
  const harness = registerHarnesses(new AiHarnessRegistry()).build(name, {
    cwd: resolve("work", "new-repo"),
    model: "test:model",
    stateDir: resolve("work", "private-harness-state", "session-1", "timeline-1", "pi"),
    resume: "pi-session-1",
    resumeCwd: resolve("work", "old-repo"),
  }) as CliHarness;
  expect(harness.options.resume).toBeUndefined();
  expect(harness.options.replayHistory).toBe(true);
  expect(harness.options.replayFromMessageId).toBeNull();
});
