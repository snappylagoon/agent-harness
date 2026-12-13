Feature: the default relevance floor of memory_search follows the embedding model
  Live (docs/specs/reports/LIVE_BEDROCK_CHECK.md, section 2): the right fact scored 0.19 on Titan v2, 0.39 on Cohere v3 and 0.53 on nomic, so the
  one floor of 0.42 hid the right Titan answers. The floor is a table by model family (`search/RelevanceFloors.ts`); a call's
  `min_relevance` still replaces it. The fact below scores a cosine of 0.35 with the query (a hashing fake of the embedder).

  Background:
    Given a session "s1" of "ann" in tenant "acme"
    And the type "chat" shares its facts with the tenant
    And a fact "f1" in the session "s1" says "The customer pays invoices by wire transfer on the first Monday of every month"

  Scenario: on Titan v2 the floor is 0.12 and the fact of cosine 0.35 comes back
    Given the host embeds with "bedrock-eu:amazon.titan-embed-text-v2:0"
    And the fact "f1" has a vector of "The customer pays invoices by wire transfer on the first Monday of every month" made by "bedrock-eu:amazon.titan-embed-text-v2:0"
    When "ann" of tenant "acme" calls "memory_search" with
      """
      { "mode": "semantic", "query": "wire transfer" }
      """
    Then the result at "facts" has 1 items

  Scenario: on nomic the floor is 0.42 and the same fact is left out, with the floor in the notice
    Given the host embeds with "ollama:nomic-embed-text"
    And the fact "f1" has a vector of "The customer pays invoices by wire transfer on the first Monday of every month" made by "ollama:nomic-embed-text"
    When "ann" of tenant "acme" calls "memory_search" with
      """
      { "mode": "semantic", "query": "wire transfer" }
      """
    Then the result at "facts" has 0 items
    And the result text contains "below the relevance floor 0.42"

  Scenario: the call's min_relevance replaces the table
    Given the host embeds with "ollama:nomic-embed-text"
    And the fact "f1" has a vector of "The customer pays invoices by wire transfer on the first Monday of every month" made by "ollama:nomic-embed-text"
    When "ann" of tenant "acme" calls "memory_search" with
      """
      { "mode": "semantic", "query": "wire transfer", "min_relevance": 0.2 }
      """
    Then the result at "facts" has 1 items
