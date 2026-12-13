Feature: memory_search has a relevance floor, and says what it left out
  Found live (docs/specs/reports/LIVE_SEARCH_CHECK.md, 1): unrelated facts came back at 0.32 to 0.40, and a query of common words matched a fact on one
  of them ("the database ran out of connections under load" found "Cap the batch concurrency ... under load" at 0.167). The words and
  meaning modes now drop a fact below `min_relevance` (default 0.4 for words, 0.42 with meaning, or the plugin's `minRelevance`), stop
  words and prepositions never match alone, and a `notice` says what was left out or why nothing was matched.

  Background:
    Given the host embeds with nothing
    And the side call "memory.extract" runs on "extractor:scripted"
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Cap the batch concurrency at four workers under load for the nightly job","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"The customer pays invoices by wire transfer on the first Monday of every month","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And "ann" opens the session "s2"
    And the session "s1" is told "Please cap the batch concurrency."
    And the session "s2" is told "How does the customer pay?"

  Scenario: a fact that shares one of three distinctive words with the query is left out, and the notice says so
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "the database ran out of connections under load" }
      """
    Then the result at "facts" has 0 items
    And the result text contains "below the relevance floor 0.4"

  Scenario: the same query with a lower min_relevance finds it
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "the database ran out of connections under load", "min_relevance": 0.1 }
      """
    Then the result at "facts" has 1 items
    And the fact 1 of the result says "Cap the batch concurrency at four workers under load for the nightly job"

  Scenario: a query of stop words and short words matches nothing, and says why
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "what is the of it" }
      """
    Then the result at "facts" has 0 items
    And the result text contains "no distinctive words"

  Scenario: a query with most of its words in the fact is found, with no notice
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "customer invoices wire transfer" }
      """
    Then the result at "facts" has 1 items
    And the fact 1 of the result says "The customer pays invoices by wire transfer on the first Monday of every month"
    And the result at "notice" is left out
