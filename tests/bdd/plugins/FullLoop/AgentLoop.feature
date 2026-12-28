Feature: A full agent loop over plugins
  The agent is built from the registries alone: its model and provider (the scripted fake provider, which can reply with real tool
  calls), its tools (the builtin file tools, a plugin of our own, a skill) and its loop (<own>, through the router). The model asks
  for a tool, the tool runs, the result goes back, the model asks for another, until it answers. Plugins change while the loop is
  between two iterations, and the next iteration sees it.

  Background:
    Given the file "box/seed.txt" contains:
      """
      seed
      """
    And the file "plugins/Tools.ts" contains:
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

  Scenario: the model calls five tools and a skill across six iterations and answers
    Given the provider "fake" replies:
      """
      - { tools: [{ name: current_time, input: { timezone: UTC } }], usage: { input: 11, output: 3 } }
      - { tools: [{ name: file_write, input: { op: "write", path: notes/out.txt, content: "written by the loop" } }], usage: { input: 12, output: 4 } }
      - { tools: [{ name: file_read, input: { op: "read", path: notes/out.txt } }], usage: { input: 13, output: 5 } }
      - { tools: [{ name: skills, input: { skill_name: review } }], usage: { input: 14, output: 6 } }
      - { tools: [{ name: greet, input: { name: Ada } }], usage: { input: 15, output: 7 } }
      - { text: "All done.", usage: { input: 16, output: 8 } }
      """
    And a kernel booted from the standard plugins
    When I run the agent: "do the whole job"
    Then the agent's turn ended as "completed"
    And the agent's answer is "All done."
    And the transcript of the turn is:
      """
      assistant: tool_use current_time {"timezone":"UTC"}
      tool: tool_result ok "2031-05-06T07:08:09*"
      assistant: tool_use file_write {"op":"write","path":"notes/out.txt","content":"written by the loop"}
      tool: tool_result ok "*"
      assistant: tool_use file_read {"op":"read","path":"notes/out.txt"}
      tool: tool_result ok "*written by the loop*"
      assistant: tool_use skills {"skill_name":"review"}
      tool: tool_result ok "Review the change, version one."
      assistant: tool_use greet {"name":"Ada"}
      tool: tool_result ok "hello Ada (v1)"
      assistant: text "All done."
      """
    And the turn's tool results were "current_time:succeeded, file_write:succeeded, file_read:succeeded, skills:succeeded, greet:succeeded"
    And the turn spent 81 tokens in and 33 tokens out over 6 model calls
    And the file "box/notes/out.txt" holds "written by the loop"

  Scenario: a write nobody approves is not offered, so the model's call to it fails and nothing is written
    Given the provider "fake" replies:
      """
      - { tools: [{ name: file_write, input: { op: "write", path: notes/out.txt, content: "never" } }] }
      - { text: "could not write" }
      """
    And the agent has nobody to approve its writes
    And the agent may use only the tools "current_time, file_write"
    And a kernel booted from the standard plugins
    When I run the agent: "write it"
    Then the agent's answer is "could not write"
    And the file "box/notes/out.txt" does not exist
    And the turn's tool results were "file_write:failed"

  Scenario: unmounting a tool plugin between two iterations gives the next call a tool error
    Given the provider "fake" replies:
      """
      - { tools: [{ name: greet, input: { name: Ada } }] }
      - { tools: [{ name: greet, input: { name: Bob } }] }
      - { text: "greeting failed the second time" }
      """
    And the agent may use only the tools "greet"
    And a kernel booted from the standard plugins
    And after the result of the tool "greet" the plugin "greet" is unmounted
    When I run the agent: "greet twice"
    Then the agent's answer is "greeting failed the second time"
    And the transcript of the turn is:
      """
      assistant: tool_use greet {"name":"Ada"}
      tool: tool_result ok "hello Ada (v1)"
      assistant: tool_use greet {"name":"Bob"}
      tool: tool_result error "*the tool 'greet' is not available*"
      assistant: text "greeting failed the second time"
      """
    And the turn's tool results were "greet:succeeded, greet:failed"
    And the "tools" registry lists "current_time, file_read, file_write, http_get"

  Scenario: editing a tool plugin's source between two iterations changes the next call
    Given the provider "fake" replies:
      """
      - { tools: [{ name: greet, input: { name: Ada } }] }
      - { tools: [{ name: greet, input: { name: Ada } }] }
      - { text: "greeted twice" }
      """
    And the agent may use only the tools "greet"
    And a kernel booted from the standard plugins
    And after the result of the tool "greet" the file "plugins/Tools.ts" has "const VERSION = \"v1\"" replaced by "const VERSION = \"v2\"" and its plugin "greet" is reloaded
    When I run the agent: "greet twice"
    Then the transcript of the turn is:
      """
      assistant: tool_use greet {"name":"Ada"}
      tool: tool_result ok "hello Ada (v1)"
      assistant: tool_use greet {"name":"Ada"}
      tool: tool_result ok "hello Ada (v2)"
      assistant: text "greeted twice"
      """
    And the plugin "greet" has swapped 1 times

  Scenario: an input that does not fit the tool's schema is a tool error the model can repair
    Given the provider "fake" replies:
      """
      - { tools: [{ name: greet, input: { who: Ada } }] }
      - { tools: [{ name: greet, input: { name: Ada } }] }
      - { text: "greeted after a repair" }
      """
    And the agent may use only the tools "greet"
    And a kernel booted from the standard plugins
    When I run the agent: "greet once"
    Then the agent's answer is "greeted after a repair"
    And the turn's tool results were "greet:failed, greet:succeeded"
    And the turn's tool result for "greet" says "input"

  Scenario: the lead delegates to a sub-agent built from the same registries, and the lead's person approves the sub-agent's write
    Given the provider "lead" replies:
      """
      - { tools: [{ name: scribe, input: { task: "save the note" } }], usage: { input: 20, output: 2 } }
      - { text: "the scribe saved it", usage: { input: 21, output: 3 } }
      """
    And the provider "scribe" replies:
      """
      - { tools: [{ name: file_write, input: { op: "write", path: scribe/note.txt, content: "ship it" } }] }
      - { text: "saved" }
      """
    And the agent is on the harness "<own>" with the model "lead:scripted"
    And the agent may use only the tools ""
    And the agent has a sub-agent "scribe" on the model "scribe:scripted" that may use only the tools "file_write"
    And a kernel booted from the standard plugins
    When I run the agent: "have the scribe do it"
    Then the agent's turn ended as "completed"
    And the transcript of the turn is:
      """
      assistant: tool_use scribe {"task":"save the note"}
      tool: tool_result ok "saved"
      assistant: text "the scribe saved it"
      """
    And the file "box/scribe/note.txt" holds "ship it"
