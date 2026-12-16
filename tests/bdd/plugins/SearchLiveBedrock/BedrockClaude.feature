@live
Feature: The real Claude Code CLI calls the four search tools on Bedrock models, with Titan embeddings
  An earlier session said something; a later session runs on the real CLI and is asked to find it and read it. Claude Code
  runs Anthropic models on Bedrock through its own Bedrock route, and any other Bedrock model through our model gateway.
  Skipped unless LIVE=1.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the agent may use only the tools "memory_search,memory_read,session"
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
  Scenario Outline: claude on <model> finds an earlier session by keyword (embedding none)
    Given the real claude CLI is the harness "claude_code" on the model "<model>"
    And the tools plugin is mounted with the embedding "none"
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "Our weekly rollout to the live servers happens every Thursday via the azure conveyor."
    Given the agent is on the harness "claude_code" with the model "<model>"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Use the session tool with op search, mode keyword and the query conveyor, then with op read on a session it finds, and tell me the name of the tool we deploy with."
    Then the turn's tool calls are printed
    And the model calls of the turn are listed with their usage
    And the CLI made a call to a search tool
    And no model call of the turn was served by the person's own Claude login
    And the final answer says "azure conveyor"

    Examples:
      | model                                                  |
      | bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0 |
      | bedrock-eu:global.zai.glm-5.3                           |

  @slow
  Scenario Outline: claude on <model> finds an earlier session by meaning with Titan v2 embeddings
    Given the real claude CLI is the harness "claude_code" on the model "<model>"
    And the memory embedder is "bedrock-eu:amazon.titan-embed-text-v2:0"
    And the tools plugin is mounted with the embedding "bedrock-eu:amazon.titan-embed-text-v2:0"
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "Our weekly rollout to the live servers happens every Thursday via the azure conveyor."
    And the earlier sessions are indexed and embedded
    Given the agent is on the harness "claude_code" with the model "<model>"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Search the earlier sessions with the session tool (op search, mode semantic) for: when do we publish software to customers, and by which tool? Then read the turn with the session tool (op read) and answer with the name of the tool."
    Then the turn's tool calls are printed
    And the model calls of the turn are listed with their usage
    And the CLI made a call to a search tool
    And no model call of the turn was served by the person's own Claude login
    And the final answer says "azure conveyor"

    Examples:
      | model                                                  |
      | bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0 |
      | bedrock-eu:global.zai.glm-5.3                           |
