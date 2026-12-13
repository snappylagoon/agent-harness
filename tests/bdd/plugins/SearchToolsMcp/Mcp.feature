Feature: The four search tools reach a CLI harness over the local MCP endpoint, tenant-filtered, with the modes the config allows
  The tools plugin registers the tools once. A CLI harness gets them from the endpoint the harness serves for the turn, like any
  other tool: the call runs in our process, for the session's caller, in the plugin's tenant. Here the CLI is a stub that speaks
  MCP: it lists the tools and calls two of them.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the agent may use only the tools "memory_search,memory_read,session_search,session_read"
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """

  Scenario: a CLI harness calls session_search and memory_search over MCP and gets the rows of the plugin's tenant only
    Given the tools plugin is mounted with the embedding "none"
    And the claude CLI is the MCP stub, which calls:
      """
      [
        { "tool": "session_search", "input": { "mode": "keyword", "query": "deploy" } },
        { "tool": "memory_search", "input": { "mode": "keyword", "query": "blue pipeline" } }
      ]
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s0" in the tenant "other"
    And the session "s0" is told "How do we deploy?"
    Given the agent is on the harness "claude_code" with the model "fake:scripted"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Search for deploys."
    Then the CLI's call number 1 succeeded
    And the CLI's call number 1 named the session "s1"
    And the CLI's call number 1 did not name the session "s0"
    And the CLI's call number 2 succeeded
    And the CLI's call number 2 found 1 facts

  Scenario: the tool list over MCP shows only the modes the config allows, with no embedding
    Given the startup log is collected
    And the tools plugin is mounted with the embedding "none"
    And the claude CLI is the MCP stub, which calls:
      """
      [ { "tool": "session_search", "input": { "mode": "semantic", "query": "deploy" } } ]
      """
    And a kernel booted from the standard plugins
    Then the startup log names the embedding mode "none" once
    Given the agent is on the harness "claude_code" with the model "fake:scripted"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Search for deploys."
    Then the CLI listed the search tools "memory_search, memory_read, session_search, session_read"
    And the CLI saw the modes "keyword, grep, glob" on the tool "session_search"
    And the CLI saw the modes "keyword, grep, glob" on the tool "memory_search"
    And the CLI's call number 1 failed saying "input/mode"

  Scenario: with an embedding model the tool list over MCP shows all five modes
    Given the tools plugin is mounted with the embedding "fake:embed"
    And the claude CLI is the MCP stub, which calls:
      """
      []
      """
    And a kernel booted from the standard plugins
    Given the agent is on the harness "claude_code" with the model "fake:scripted"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Search for deploys."
    Then the CLI saw the modes "hybrid, semantic, keyword, grep, glob" on the tool "session_search"
    And the CLI saw the modes "hybrid, semantic, keyword, grep, glob" on the tool "memory_search"
