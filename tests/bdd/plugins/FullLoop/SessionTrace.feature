Feature: A session of tool-calling turns is explained from stored data alone
  Turns run inside a session kept on the storage seam (a libSQL file, through the storage plugin). While they run, the kernel
  notes which plugin served each model, tool and harness call (its row, its bundle hash, its version), and an archive plugin keeps
  that next to the session's event trace. Afterwards a trace is built from those stores only: no registry, no plugin and no live
  object is consulted, so it can be built by another process, and after the kernel was rebooted. Every step names the step it hangs
  from, and a trace with a gap says so.

  Background:
    Given the file "plugins/Tools.ts" contains:
      """
      import { definePlugin, PluginCapability } from "$KERNEL";

      const VERSION = "v1";

      export default definePlugin({
        name: "tools-greet",
        capabilities: [PluginCapability.ContributeTools],
        inject: ["tools"],
        apply(ctx) {
          ctx.tools.register(
            "greet",
            {
              version: VERSION,
              access: "read",
              description: "Greets by name.",
              inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
              handler: (input) => `hello ${String(input.name)} (${VERSION})`,
            },
            ctx,
          );
        },
      });
      """
    And the file "skills/review/SKILL.md" contains:
      """
      ---
      name: review
      description: How to review a change
      ---
      Review the change, version one.
      """

  Scenario: every step of a six-iteration turn is linked, timed, counted and attributed to the plugin that served it
    Given the provider "fake" replies:
      """
      - { tools: [{ name: current_time, input: { timezone: UTC } }], usage: { input: 10, output: 2 } }
      - { tools: [{ name: skills, input: { skill_name: review } }], usage: { input: 11, output: 3 } }
      - { tools: [{ name: file_write, input: { op: "write", path: notes/out.txt, content: "traced" } }], usage: { input: 12, output: 4 } }
      - { tools: [{ name: greet, input: { name: Ada } }], usage: { input: 13, output: 5 } }
      - { tools: [{ name: greet, input: { name: Ada } }], usage: { input: 14, output: 6 } }
      - { text: "traced everything", usage: { input: 15, output: 7 } }
      """
    And a kernel booted from the standard plugins
    And after the result of the tool "greet" the file "plugins/Tools.ts" has "const VERSION = \"v1\"" replaced by "const VERSION = \"v2\"" and its plugin "greet" is reloaded
    When I open a session on the storage seam
    And I send "run the whole job" in the session
    Then turn 1 of the session ended as "final_answer"
    And the file "box/notes/out.txt" holds "traced"
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has exactly one root, the session
    And every step of the trace hangs from a step the trace has
    And the trace's tool calls are "current_time, skills, file_write, greet, greet"
    And every tool call of the trace hangs from the model response that asked for it and has its result
    And every model response of the trace hangs from its model request
    And the trace's tool results are "current_time:succeeded, skills:succeeded, file_write:succeeded, greet:succeeded, greet:succeeded"
    And the trace shows an approval for "file_write" decided as "approved"
    And the trace's turns used 75 tokens in and 27 tokens out in 6 model calls
    And every step of the trace that took time says how long
    And the model calls were served by the model "fake:scripted" of the plugin "provider-fake" through the provider "fake" of the plugin "provider-fake"
    And every turn of the trace ran on the harness "<own>" served by the plugin "own"
    And the tool calls of "file_write" were served by the plugin "builtin"
    And the tool calls of "current_time" were served by the plugin "builtin"
    And the call of the skill "review" was served by the plugin "skills"
    And the tool calls of "greet" were served by 2 different bundles of the plugin "greet"
    And the tool call number 1 of "greet" was served by a bundle that differs from number 2
    And the tool call of "greet" number 1 says "hello Ada (v1)"
    And the tool call of "greet" number 2 says "hello Ada (v2)"
    And the provenance archive holds a record for every tool call of the trace
    And the rendered trace contains "tool call greet"
    And the rendered trace contains "plugin \"builtin\""
    And the rendered trace is printed

  Scenario: a tool whose plugin was unmounted mid-turn is in the trace as a call no plugin served, and failed
    Given the provider "fake" replies:
      """
      - { tools: [{ name: greet, input: { name: Ada } }] }
      - { tools: [{ name: greet, input: { name: Bob } }] }
      - { text: "the second greeting failed" }
      """
    And a kernel booted from the standard plugins
    And after the result of the tool "greet" the plugin "greet" is unmounted
    When I open a session on the storage seam
    And I send "greet twice" in the session
    And I explain the session from its stored data
    Then the trace has no problems
    And the trace's tool results are "greet:succeeded, greet:failed"
    And the tool call of "greet" number 1 was served by the plugin "greet"
    And the tool call of "greet" number 2 was served by no plugin and failed

  Scenario: a sub-agent's session hangs from the lead's call, and its approval was answered at the origin session
    Given the provider "lead" replies:
      """
      - { tools: [{ name: scribe, input: { task: "save the note", model: "scribe:scripted" } }], usage: { input: 20, output: 2 } }
      - { text: "the scribe saved it", usage: { input: 21, output: 3 } }
      """
    And the provider "scribe" replies:
      """
      - { tools: [{ name: file_write, input: { op: "write", path: scribe/note.txt, content: "ship it" } }], usage: { input: 5, output: 1 } }
      - { text: "saved", usage: { input: 6, output: 2 } }
      """
    And the agent is on the harness "<own>" with the model "lead:scripted"
    And the agent may use only the tools ""
    And the agent has nobody to approve its writes
    And the agent has a sub-agent "scribe" on the model "scribe:scripted" that may use only the tools "file_write"
    And a kernel booted from the standard plugins
    When I open a session on the storage seam
    And I send "have the scribe do it" in the session without waiting
    Then an approval for "file_write" waits at the origin session
    When the origin session approves it
    And the session's turn finishes
    Then turn 1 of the session ended as "final_answer"
    And the file "box/scribe/note.txt" holds "ship it"
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has 2 sessions and 2 turns
    And the trace reaches the session of the sub-agent "scribe" from the lead's call of it
    And the sub-agent "scribe" calls were served by the plugin "builtin" for "file_write"
    And the trace shows an approval for "file_write" raised in the session of "scribe" and answered by "ann"
    And the trace's turns used 52 tokens in and 8 tokens out in 4 model calls
    And the rendered trace is printed

  Scenario: after the kernel is rebooted over the same database the session goes on and its trace holds both halves
    Given the provider "fake" replies:
      """
      - { tools: [{ name: greet, input: { name: Ada } }], usage: { input: 10, output: 1 } }
      - { text: "first half", usage: { input: 11, output: 2 } }
      """
    And a kernel booted from the standard plugins
    When I open a session on the storage seam
    And I send "first" in the session
    Then turn 1 of the session ended as "final_answer"
    When in the file "plugins/Tools.ts" "const VERSION = \"v1\"" is replaced by "const VERSION = \"v2\""
    And the kernel is rebooted with the provider "fake" now replying:
      """
      - { tools: [{ name: greet, input: { name: Bob } }], usage: { input: 12, output: 3 } }
      - { text: "second half", usage: { input: 13, output: 4 } }
      """
    And I continue the same session on the storage seam
    And I send "second" in the session
    Then turn 2 of the session ended as "final_answer"
    And the session holds 2 turns on its timeline
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 sessions and 2 turns
    And the trace's tool calls are "greet, greet"
    And the tool call of "greet" number 1 says "hello Ada (v1)"
    And the tool call of "greet" number 2 says "hello Bob (v2)"
    And the tool call number 1 of "greet" was served by a bundle that differs from number 2
    And the trace's turns were noted by 2 different boots of the kernel
    And the trace's turn 2 model request 1 was sent 5 messages
    And the trace's turns used 46 tokens in and 10 tokens out in 4 model calls
    And the rendered trace is printed

  Scenario: a session whose stored events were lost is not passed off as explained
    Given the provider "fake" replies:
      """
      - { tools: [{ name: greet, input: { name: Ada } }] }
      - { text: "done" }
      """
    And a kernel booted from the standard plugins
    When I open a session on the storage seam
    And I send "greet" in the session
    And the stored events of the session are deleted
    And I explain the session from its stored data
    Then the trace has a problem mentioning "counted 2 model calls but the trace has 0"
    And the trace has a problem mentioning "counted 1 tool calls but the trace has 0"

  Scenario: a background tool's job is in the trace, hanging from the call that started it, with the turn that delivered its result
    Given the file "plugins/Report.ts" contains:
      """
      import { definePlugin, PluginCapability } from "$KERNEL";
      import { registerRuntime } from "$REPO/packages/plugin-tools/src/Runtime";
      import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
      import { LocalRuntime, tool } from "@agent-harness/agent/tools/Local";

      const gate = globalThis as unknown as { __reportRelease?: () => void; __reportGate?: Promise<void> };
      gate.__reportGate = new Promise<void>((release) => {
        gate.__reportRelease = release;
      });

      export default definePlugin({
        name: "tools-report",
        capabilities: [PluginCapability.ContributeTools],
        inject: ["tools"],
        async apply(ctx) {
          const report = tool({
            name: "run_report",
            description: "Builds the report. It takes a long time.",
            access: AiToolAccess.Read,
            background: true,
            run: async () => {
              await gate.__reportGate;
              return "report: 42 rows";
            },
          });
          await registerRuntime(ctx, LocalRuntime.of(report));
        },
      });
      """
    And the extra plugin "report" from "$WORK/plugins/Report.ts" with the options "{}"
    And the provider "fake" replies:
      """
      - { tools: [{ name: run_report, input: {} }], usage: { input: 5, output: 1 } }
      - { text: "It is running.", usage: { input: 6, output: 2 } }
      - { text: "The report is ready: 42 rows.", usage: { input: 7, output: 3 } }
      """
    And a kernel booted from the standard plugins
    When I open a session on the storage seam
    And I send "build the report" in the session
    Then turn 1 of the session ended as "final_answer"
    When the background work of the tool plugin is released and its end delivered
    And the turn the job's end started is run and ends as "final_answer"
    And I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 sessions and 2 turns
    And the trace has a job for "run_report" that succeeded with "report: 42 rows", delivered as "continuation", started by the call that asked for it
    And the tool calls of "run_report" were served by the plugin "report"
    And the rendered trace is printed
