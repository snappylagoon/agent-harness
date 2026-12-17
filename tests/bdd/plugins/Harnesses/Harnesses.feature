Feature: Harnesses as plugins
  Each harness is a plugin that registers itself into the harnesses registry with its capabilities and a factory for the real
  harness. A router picks one by id from the registry at every request. claude_code here runs a stub executable that answers
  "stub says hi"; <own> is our own loop, answering from the agent's scripted model "own says hi".

  Background:
    Given a kernel booted from this plugins file:
      """
      plugins:
        - id: own
          module: ./packages/plugin-harnesses/src/AgentHarness.ts
        - id: claude
          module: ./packages/plugin-harnesses/src/ClaudeCode.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB", "stub says hi"] }
        - id: pi
          module: ./packages/plugin-harnesses/src/Pi.ts
          options: { allowAmbientLogin: true }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """

  Scenario: the plugins mount and the registry lists the three harnesses with their capabilities
    Then the plugin "own" is "active"
    And the plugin "claude" is "active"
    And the plugin "pi" is "active"
    And the harnesses registry lists "<own>, claude_code, pi"
    And the harness "<own>" says it has a graph
    And the harness "<own>" says it has approvals "hold" and needs "nothing"
    And the harness "claude_code" says it has approvals "hold" and needs "cli, filesystem"
    And the harness "pi" says it has approvals "hold" and needs "cli, filesystem"
    And the registry id "claude_code" is owned by the plugin "claude"

  Scenario: naming claude_code runs it on the person's own login, and no key of the host reaches the child
    Given the host environment has "ANTHROPIC_API_KEY" set to "sk-host-secret"
    And the host environment has "OPENAI_API_KEY" set to "sk-host-other"
    And the host environment has "CLAUDE_CONFIG_DIR" set to "somewhere"
    When the plugins file becomes:
      """
      plugins:
        - id: claude
          module: ./packages/plugin-harnesses/src/ClaudeCode.ts
          options: { command: ["bun", "$STUB", "env:ANTHROPIC_API_KEY,OPENAI_API_KEY,CLAUDE_CONFIG_DIR"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    And I ask through the router for "claude_code"
    Then the answer is "ANTHROPIC_API_KEY=absent,OPENAI_API_KEY=absent,CLAUDE_CONFIG_DIR=present"

  Scenario: the factories build the real harnesses
    Then the router builds a harness named "claude_code" for "claude-code"
    And the router builds a harness named "pi" for "pi"

  Scenario Outline: a turn through the router reaches the chosen harness
    When I ask through the router for "<harness>"
    Then the answer is "<answer>"

    Examples:
      | harness       | answer        |
      | <own> | own says hi   |
      | claude_code   | stub says hi  |
      | claude-code   | stub says hi  |

  Scenario: a harness nobody mounted is an error that says what is mounted
    When I ask through the router for "strands"
    Then routing fails saying "no harness \"strands\" is mounted (mounted: <own>, claude_code, pi)"

  Scenario: the existing registry is the same view over what is mounted
    Then the old registry sees "<own>, claude_code, pi"
    And the old registry builds "<own>" as "null"
    And the old registry builds "claude_code" as "claude_code"

  Scenario: unmounting claude-code removes it and routing to it errors clearly
    When the plugin "claude" is unmounted
    Then the harnesses registry lists "<own>, pi"
    When I ask through the router for "claude-code"
    Then routing fails saying "its plugin is not mounted or was unmounted"
    When I ask through the router for "<own>"
    Then the answer is "own says hi"

  Scenario: a second provider of the same harness id is refused and the first stays
    When the plugins file becomes:
      """
      plugins:
        - id: own
          module: ./packages/plugin-harnesses/src/AgentHarness.ts
        - id: claude
          module: ./packages/plugin-harnesses/src/ClaudeCode.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB", "stub says hi"] }
        - id: claude-two
          module: ./packages/plugin-harnesses/src/ClaudeCode.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB", "second says hi"] }
        - id: pi
          module: ./packages/plugin-harnesses/src/Pi.ts
          options: { allowAmbientLogin: true }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    Then the plugin "claude" is "active"
    And the plugin "claude-two" is "failed" with an error mentioning "claude_code"
    And the registry id "claude_code" is owned by the plugin "claude"
    When I ask through the router for "claude_code"
    Then the answer is "stub says hi"

  Scenario: swapping a harness plugin live changes where the next turn goes, and an old session is unaffected
    Given I open the session "old" on "claude_code"
    When the plugins file becomes:
      """
      plugins:
        - id: own
          module: ./packages/plugin-harnesses/src/AgentHarness.ts
        - id: claude
          module: ./packages/plugin-harnesses/src/ClaudeCode.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB", "swapped says hi"] }
        - id: pi
          module: ./packages/plugin-harnesses/src/Pi.ts
          options: { allowAmbientLogin: true }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    And I ask through the router for "claude_code"
    Then the answer is "swapped says hi"
    When I ask on the session "old"
    Then the answer is "stub says hi"

  Scenario: unmounting a harness while idle disposes what it built
    Given I open the session "idle" on "claude_code"
    When the plugin "claude" is unmounted
    Then the lifecycle events are "built claude_code, released claude_code"

  Scenario: a failing harness plugin is isolated
    When the plugins file becomes:
      """
      plugins:
        - id: own
          module: ./packages/plugin-harnesses/src/AgentHarness.ts
        - id: broken
          module: ./packages/plugin-harnesses/src/DoesNotExist.ts
        - id: pi
          module: ./packages/plugin-harnesses/src/Pi.ts
          options: { allowAmbientLogin: true }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    Then the plugin "broken" is "failed" with an error mentioning "DoesNotExist"
    And the plugin "own" is "active"
    And the harnesses registry lists "<own>, pi"
    When I ask through the router for "<own>"
    Then the answer is "own says hi"
