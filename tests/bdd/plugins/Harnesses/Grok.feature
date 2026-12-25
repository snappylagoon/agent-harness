Feature: The grok harness over ACP
  The grok plugin runs `grok agent stdio` as an ACP agent. Here the agent is a stub executable that speaks ACP on stdio: it answers
  "grok says hi", and with the argument `tools` it first asks permission to write a file. No real grok and no login are used.

  Background:
    Given a kernel booted from this plugins file:
      """
      plugins:
        - id: own
          module: ./packages/plugin-harnesses/src/AgentHarness.ts
        - id: grok
          module: ./packages/plugin-harnesses/src/Grok.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_GROK"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """

  Scenario: the plugin registers grok with honest capabilities
    Then the plugin "grok" is "active"
    And the harness "grok" says it has approvals "hold" and needs "cli, filesystem"
    And the registry id "grok" is owned by the plugin "grok"

  Scenario: a turn is answered by the ACP agent
    When I ask through the router for "grok"
    Then the answer is "grok says hi"

  Scenario Outline: a write the agent asks permission for follows the person's answer
    Given the plugins file becomes:
      """
      plugins:
        - id: grok
          module: ./packages/plugin-harnesses/src/Grok.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_GROK", "tools", "the file was written"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    And the approver says "<approver>"
    When I ask through the router for "grok"
    Then the turn ends "<status>" saying "<text>"

    Examples:
      | approver | status    | text                 |
      | allow    | completed | the file was written |
      | deny     | canceled  |                      |

  Scenario Outline: a progressive turn recognises a hosted Agha call and follows the session permissions
    Given the plugins file becomes:
      """
      plugins:
        - id: grok
          module: ./packages/plugin-harnesses/src/Grok.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_GROK", "hosted", "the file was written"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    And a progressive session with permission mode "<mode>" offering the hosted tool "bash"
    And the approver says "<approver>"
    When I ask through the router for "grok"
    Then the turn ends "<status>" saying "<text>"

    Examples:
      | mode               | approver | status    | text                 |
      | bypass_permissions | deny     | completed | the file was written |
      | manual             | allow    | completed | the file was written |
      | manual             | deny     | canceled  |                      |

  Scenario: a turn the person cancels ends canceled
    Given the plugins file becomes:
      """
      plugins:
        - id: grok
          module: ./packages/plugin-harnesses/src/Grok.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_GROK", "slow"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "grok" and cancel it once it speaks
    Then the turn ends "canceled" saying ""

  Scenario: an agent process that dies ends the turn failed
    Given the plugins file becomes:
      """
      plugins:
        - id: grok
          module: ./packages/plugin-harnesses/src/Grok.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB_GROK", "crash"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "grok"
    Then the turn ends "failed" saying ""

  Scenario: nobody can approve a write, so the agent is not started
    Given the approver says "none"
    When I ask through the router for "grok"
    Then the turn fails with the code "cli_approval_unavailable"

  Scenario: a row with neither the grok login nor an API key is refused
    Given the plugins file becomes:
      """
      plugins:
        - id: grok
          module: ./packages/plugin-harnesses/src/Grok.ts
          options: { command: ["bun", "$STUB_GROK"] }
        - id: router
          module: ./packages/plugin-harnesses/src/Router.ts
      """
    When I ask through the router for "grok"
    Then routing fails saying "set allowAmbientLogin: true on its plugin row, or name an API key with apiKeySecret"
