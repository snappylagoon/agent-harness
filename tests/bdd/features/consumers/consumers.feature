Feature: The library is consumable from another program
  The examples are the contract with the repositories that build on the packages. They run offline, as separate processes,
  so an import path or an export that rots fails here and not in somebody else's CLI.

  Scenario: The minimal CLI runs a turn with a tool call on a scripted model
    When I run the example "minimal-cli.ts" with arguments "Oslo"
    Then the example exits with code 0
    And the example prints "The weather in Oslo is 12 degrees."

  Scenario: The minimal CLI takes its default city
    When I run the example "minimal-cli.ts" with no arguments
    Then the example exits with code 0
    And the example prints "The weather in Lisbon is 21 degrees."

  Scenario: The consumer preparation script writes a project whose workspaces close over the packages
    When I prepare a consumer project asking for the package "agent"
    Then the consumer manifest has the workspaces "agent, core, openrouter, protocol"
    And the consumer manifest depends on "@agent-harness/agent" as "workspace:*"
    And the consumer project has the files "tsconfig.json, bunfig.toml, src/main.ts"

  Scenario Outline: A consumer boots the host from a plugins file of package specifiers, runs a turn with a tool call, and searches what it said (<embedding>)
    When I run the example "consumer-sessions.ts" with arguments "<embedding>"
    Then the example exits with code 0
    And the example prints "turn 2 final_answer"
    And the example prints "history <mode> true <semantic>"
    And the example prints "read 1 turn"

    Examples:
      | embedding | mode    | semantic |
      | none      | keyword | false    |
      | fake      | hybrid  | true     |
