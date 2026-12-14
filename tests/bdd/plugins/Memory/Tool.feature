Feature: memory_search is a plugin of the registry, configured in a plugins file, and an agent built from the registries uses it
  The plugin `tools-memory` mounts from a plugins row (its options are data, not functions): the tenant whose facts it reads,
  the most the agent may see of them, and an embedding mode (`none` or a model). The person a search is for is the caller of the call, and what
  the model asks only narrows what the row allows.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the memory embedder is "fake:embed"
    And the agent may use only the tools "memory_search"
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """

  Scenario Outline: the model searches the tenant's facts through a plugins row, and finds what its caller may see
    Given the host acts in the tenant "main-$TENANT"
    And the extra plugin "memory" from "$REPO/packages/plugin-tools/src/Memory.ts" with the options "{\"tenant\":\"main-$TENANT\",\"scope\":<scope>}"
    And the provider "fake" replies:
      """
      - "Noted."
      - { tools: [{ name: memory_search, input: { query: "blue pipeline deploys" } }] }
      - "I looked."
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "<who>" opens the session "s2" in the tenant "main"
    And the session "s2" is told "What do you remember about deploys?"
    Then the last request to "fake" <shows> "Deploys go through the blue pipeline"
    And the tool "memory_search" is among the registry's tools

    Examples:
      | who | scope                         | shows                |
      | ann | {}                            | contains             |
      | bob | {}                            | does not contain     |
      | ann | {\"agentRefs\":[\"nobody\"]}  | does not contain     |
