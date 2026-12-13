Feature: Search correctness at the edges: words, vectors and the cut of a text

  Background:
    Given a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "今天的天气怎么样" and is answered "明天会下雨"

  Scenario: a query of words a word search ignores says so, and does not return nothing silently
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "the of an"}
      """
    Then there are no hits
    And the search has a notice containing "no distinctive words"

  Scenario: a query with a distinctive word has no notice
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "下雨"}
      """
    Then the hits are "s1/1/last"
    And the search has no notice

  Scenario: a two-character word of a language written without spaces is a word
    Then the words of "天气 的" are "天气"
    And the words of "ok no" are ""
    And the words of "pipeline of the 42" are "pipeline"

  Scenario: a cosine is never NaN, whatever the vectors hold
    Then the cosine of vectors that are not comparable is never NaN

  Scenario: a snippet never holds half of an emoji
    Then a snippet cut at either side of an emoji holds no half of one

  Scenario: a page cut in the middle of an emoji holds no half of one
    Given a turn 2 of "s1" started at "2026-03-01T11:00:00Z" holds only "😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀"
    When "ann" reads the first 201 characters of turn 2 of "s1" of tenant "acme"
    Then what was read holds no half of an emoji
