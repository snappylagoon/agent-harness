Feature: The agent's model reaches a CLI harness, which never silently runs on its own login
  Found live: `registryAgent` asked the router for a harness with only a working directory, so the claude CLI ran on the person's
  own account and answered as `claude-sonnet-5-5`. The agent's model now goes to every harness that selects a model; a harness that
  was not told one refuses, unless its plugin row says `allowAmbientLogin: true`.

  Background:
    Given the provider "fake" replies:
      """
      - "unused"
      """

  Scenario: the agent's model is the model of the claude_code harness
    Given the extra plugin "claude" from "$REPO/packages/plugin-harnesses/src/ClaudeCode.ts" with the options '{"command": ["bun", "$STUB", "claude says hello"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "claude_code" with the model "ollama:qwen3.5:4b"
    When the agent is built
    Then the harness of the built agent runs on the model "ollama:qwen3.5:4b"

  Scenario Outline: a CLI harness with no model and no ambient permission refuses to be built
    Given the extra plugin "cli" from "$REPO/packages/plugin-harnesses/src/<module>" with the options '{"command": ["bun", "$STUB", "says hello"]}'
    And a kernel booted from the standard plugins
    When the router is asked for the harness "<harness>" with no model
    Then building the agent was refused saying "ambient"

    Examples:
      | module        | harness     |
      | ClaudeCode.ts | claude_code |
      | Codex.ts      | codex       |
      | Pi.ts         | pi          |

  Scenario: a row that allows the ambient login runs the CLI as the person has it, and the agent's model is not forwarded
    Given the extra plugin "claude" from "$REPO/packages/plugin-harnesses/src/ClaudeCode.ts" with the options '{"command": ["bun", "$STUB", "claude says hello"], "allowAmbientLogin": true}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "claude_code" with the model "fake:scripted"
    When the agent is built
    Then the harness of the built agent has no model of its own
    When I run the agent: "hello"
    Then the agent's answer is "claude says hello"
