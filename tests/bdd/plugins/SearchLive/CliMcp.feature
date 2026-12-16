@live
Feature: The real Claude Code and Codex CLIs call the four search tools over MCP, on real models
  An earlier session said something (a scripted model keeps it, a scripted extractor keeps a fact). A later session runs on the
  real CLI through our model gateway, with the tools plugin mounted: the CLI is asked to find what was said and read it.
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
      - '{"facts":[{"kind":"fact","text":"Rollouts to the live servers run every Thursday through the azure conveyor","from_messages":["$MESSAGE_ID"],"tags":["deploy"]}]}'
      - '{"facts":[]}'
      """
    And the real providers are mounted

  @slow
  Scenario Outline: <cli> on <model> finds and reads an earlier session by keyword (embedding none)
    Given the real <cli> CLI is the harness "<harness>" on the model "<model>"
    And the tools plugin is mounted with the embedding "none"
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "Our weekly rollout to the live servers happens every Thursday via the azure conveyor."
    Given the agent is on the harness "<harness>" with the model "<model>"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "In an earlier session we talked about a rollout. Use the session tool with op search, mode keyword and the query rollout, then the session tool with op read on the session it finds, and tell me the name of the tool we deploy with."
    Then the turn's tool calls are printed
    And the model calls of the turn are printed
    And the CLI made a call to a search tool
    And the final answer says "azure conveyor"

    Examples:
      | cli    | harness     | model                                                 |
      | claude | claude_code | ollama:qwen3.5:4b                                     |
      | claude | claude_code | bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0 |

  @slow
  Scenario Outline: <cli> on <model> finds an earlier session by meaning with an embedding model
    Given the real <cli> CLI is the harness "<harness>" on the model "<model>"
    And the memory embedder is "ollama:nomic-embed-text:latest"
    And the tools plugin is mounted with the embedding "ollama:nomic-embed-text:latest"
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "Our weekly rollout to the live servers happens every Thursday via the azure conveyor."
    And the earlier sessions are indexed and embedded
    Given the agent is on the harness "<harness>" with the model "<model>"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Search the earlier sessions with the session tool (op search, mode semantic) for: when do we publish software to customers, and by which tool? Then read the turn with the session tool (op read) and answer with the tool's name."
    Then the turn's tool calls are printed
    And the model calls of the turn are printed
    And the CLI made a call to a search tool
    And the final answer says "azure conveyor"

    Examples:
      | cli    | harness     | model                                                 |
      | claude | claude_code | ollama:qwen3.5:4b                                     |
      | claude | claude_code | bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0 |

  @slow
  Scenario: codex on ollama:qwen3.5:4b is told which tool to call and finds an earlier session
    Given the real codex CLI is the harness "codex" on the model "ollama:qwen3.5:4b"
    And the memory embedder is "ollama:nomic-embed-text:latest"
    And the tools plugin is mounted with the embedding "ollama:nomic-embed-text:latest"
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "Our weekly rollout to the live servers happens every Thursday via the azure conveyor."
    And the earlier sessions are indexed and embedded
    Given the agent is on the harness "codex" with the model "ollama:qwen3.5:4b"
    When "ann" opens the session "s2" in the tenant "main"
    And the session "s2" is told "Do not list resources. Call the MCP tool session with op search, mode semantic and the query: how do we publish software. Then say which tool the result names."
    Then the turn's tool calls are printed
    And the CLI made a call to a search tool
    And the final answer says "azure conveyor"
