Feature: The antigravity harness over ACP
  The antigravity plugin runs `agy acp` as an ACP agent. Here the agent is a stub executable that speaks ACP on stdio: it answers
  "antigravity says hi", and with the argument `tools` it first asks permission to write a file. No real agy and no sign-in are used.

  Background:
    Given a kernel booted from this plugins file:
      """
      plugins:
        - id: own
          module: ./packages/plugin-harnesses/src/AgentHarness.ts
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_AGY"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """

  Scenario: the plugin registers antigravity with honest capabilities
    Then the plugin "antigravity" is "active"
    And the harness "antigravity" says it has approvals "hold" and needs "cli, filesystem"
    And the registry id "antigravity" is owned by the plugin "antigravity"

  Scenario: a turn is answered by the ACP agent
    When I ask through the router for "antigravity"
    Then the answer is "antigravity says hi"

  Scenario Outline: a write the agent asks permission for follows the person's answer
    Given the plugins file becomes:
      """
      plugins:
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_AGY", "tools", "the file was written"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    And the approver says "<approver>"
    When I ask through the router for "antigravity"
    Then the turn ends "<status>" saying "<text>"

    Examples:
      | approver | status    | text                 |
      | allow    | completed | the file was written |
      | deny     | canceled  |                      |

  Scenario: a turn the person cancels ends canceled
    Given the plugins file becomes:
      """
      plugins:
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_AGY", "slow"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "antigravity" and cancel it once it speaks
    Then the turn ends "canceled" saying ""

  Scenario: a session the agent can load is resumed
    Given the plugins file becomes:
      """
      plugins:
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_AGY", "resume"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "antigravity" resuming the session "earlier-session"
    Then the answer is "resumed earlier-session"

  Scenario: an agent version below the supported one is refused
    Given the plugins file becomes:
      """
      plugins:
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_AGY", "old"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "antigravity"
    Then the turn ends "failed" saying ""

  Scenario Outline: --gemini-dir reaches the agent only when the row sets geminiDir
    Given the plugins file becomes:
      """
      plugins:
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { allowAmbientLogin: true, <dir>command: ["bun", "$STUB_AGY", "echo-argv"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "antigravity"
    Then the turn ends "completed" saying "<arguments>"

    Examples:
      | dir                  | arguments                                       |
      |                      | echo-argv acp                                   |
      | geminiDir: /tmp/gem, | echo-argv acp --gemini-dir /tmp/gem             |

  Scenario: a row without the person's own sign-in is refused
    Given the plugins file becomes:
      """
      plugins:
        - id: antigravity
          module: ./packages/plugin-harnesses/src/Antigravity.ts
          options: { command: ["bun", "$STUB_AGY"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "antigravity"
    Then routing fails saying "set allowAmbientLogin: true on its plugin row"
