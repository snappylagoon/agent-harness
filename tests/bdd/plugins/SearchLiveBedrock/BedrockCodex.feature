@live
Feature: The real Codex CLI calls the four search tools on a Bedrock model through the gateway
  Codex always reaches its model through our gateway (Responses wire to the client). On Ollama's small models it never called one
  of our tools; this asks a capable model. Skipped unless LIVE=1.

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
      - "Understood, the azure conveyor it is."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[]}'
      - '{"facts":[]}'
      """
    And the real providers are mounted

  @slow
  Scenario Outline: codex on <model> finds an earlier session by meaning with Titan v2 embeddings
    Given the real codex CLI is the harness "codex" on the model "<model>"
    And the memory embedder is "bedrock-eu:amazon.titan-embed-text-v2:0"
    And the tools plugin is mounted with the embedding "bedrock-eu:amazon.titan-embed-text-v2:0"
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "Our weekly rollout to the live servers happens every Thursday via the azure conveyor."
    And the earlier sessions are indexed and embedded
    Given the agent is on the harness "codex" with the model "<model>"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Search the earlier sessions with the MCP tool session_search (mode semantic) for: when do we publish software to customers, and by which tool? Then read the turn with session_read and answer with the name of the tool."
    Then the turn's tool calls are printed
    And the model calls of the turn are listed with their usage
    And the CLI made a call to a search tool
    And the final answer says "azure conveyor"

    Examples:
      | model                                                  |
      | bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0 |
