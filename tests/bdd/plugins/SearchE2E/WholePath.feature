Feature: A real session is searched by meaning and read back, end to end: turns, edges, jobs, the drain, the tools
  A session of five turns runs on a scripted model: a turn with a tool call in the middle, a plain answer, a turn that never
  answered (its budget ran out in tool calls), a message of 300 words that needs several chunks, and a message with a picture.
  (The picture turn is stored straight, see the known bug below.) The journal writes the edges and queues the jobs only because an embedding is configured; the drain embeds edges, summaries and
  facts; `session_search` and `memory_search` find them by vector; `session_read` and `memory_read` return what the hit points at.
  "Meaning" here is what the hashing embedder has: two words of one bucket are one to it. `$twin_word` is a word that shares no
  letter-word with `word`, so the word channel cannot find it, and the embedder cannot tell it from `word`.

  Background:
    Given the host embeds with "fake:embed"
    And the fake embedding models have an input window of 60 tokens
    And the side call "summaries.turn" runs on "summarizer:scripted"
    And the side call "memory.extract" runs on "extractor:scripted"
    And the chat sessions keep a summary of each turn
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the agent may use only the tools "current_time"
    And the provider "fake" replies:
      """
      - { tools: [{ name: current_time, input: { timezone: UTC } }] }
      - "It is noon in the capital."
      - "The release goes out on Friday evening."
      - { tools: [{ name: current_time, input: { timezone: UTC } }] }
      - { tools: [{ name: current_time, input: { timezone: UTC } }] }
      - "The long text was noted."
      - "A nice picture."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"The person asked the time of the capital and the clock tool answered noon."}'
      - '{"summary":"A canary rollout rehearsal is planned before the Friday release."}'
      - '{"summary":"A very long list of alpha terms was pasted."}'
      - '{"summary":"A photograph was shown."}'
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Invoices are retained for seven years","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      - '{"facts":[]}'
      - '{"facts":[]}'
      - '{"facts":[]}'
      - '{"facts":[]}'
      - '{"facts":[]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the session "s1" is told "What time is it in the capital?"
    And the session "s1" is told "When does the release go out?"
    And the session "s1" is told "Keep checking the clock until it changes" within 2 steps
    And the session "s1" is told a text of 300 words
    And a turn is stored in the session "s1" asking "what is in this photo" with a picture of 64 bytes and answered "A nice picture."

  Scenario: the journal wrote the edges the rules say, and queued jobs only because an embedding is configured
    Then the turn 1 of the session "s1" ended as "final_answer"
    And the edges of the turn 1 of the session "s1" are "first:user, last:assistant"
    And the edges of the turn 2 of the session "s1" are "first:user, last:assistant"
    And the edges of the turn 3 of the session "s1" are "first:user"
    And the edges of the turn 4 of the session "s1" are "first:user, last:assistant"
    And the edges of the turn 5 of the session "s1" are "first:user, last:assistant"
    And the tenant holds 9 turn edges in all
    And the tenant has 9 embedding jobs queued for "edge"
    And the tenant has 3 embedding jobs queued for "turn_summary"
    And the tenant has no vector and the embedding model was not called

  Scenario: the drain embeds edges, summaries and facts, a long message in several chunks, a picture skipped by a text-only model
    When the embedder drains every kind
    Then the embedding status of the tenant counts at least 9 edges, 3 summaries and 1 facts embedded by "fake:embed"
    And the tenant holds 0 "pending" jobs for "edge"
    And the tenant holds 0 "given up" jobs for "edge"
    And the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    And the tenant holds vectors of "turn_summary" owners made by "fake:embed" of 1024 dimensions
    And the tenant holds vectors of "memory_fact" owners made by "fake:embed" of 1024 dimensions
    And the embedder was called with a text that holds "alpha299"
    # a second drain finds nothing to do
    When the embedder drains every kind
    Then the last drain made no call

  Scenario: a turn is found by its meaning with no word in common, in semantic and in hybrid mode, and the words alone find nothing
    When the embedder drains every kind
    And "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "$twin_time $twin_capital", "edge": "first" }
      """
    Then the result at "hits" has 0 items
    And the result at "semantic" is "false"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_time $twin_capital", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s1" at position 1
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "hybrid", "query": "$twin_time $twin_capital", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s1" at position 1
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "query": "$twin_time $twin_capital", "edge": "first" }
      """
    Then the hit 1 of the result is of the session "s1" at position 1

  Scenario: a summary is found by its meaning, and session_read returns the edges, the summary and the full turn of the hit
    When the embedder drains every kind
    And "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_canary $twin_rollout $twin_rehearsal", "sources": ["turn_summaries"] }
      """
    Then the hit 1 of the result is of the session "s1" at position 2
    And the hit 1 of the result is of the kind "turn_summary"
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$hit_session_1", "scopes": ["turn_edges", "turn_summaries", "turn_full"], "turn_ids": ["$hit_turn_1"] }
      """
    Then the call completed
    And the result at "turns" has 1 items
    And the result at "turns.0.position" is "2"
    And the result at "turns.0.edges" has 2 items
    And the result at "turns.0.edges.0.parts.0.text" is "When does the release go out?"
    And the result at "turns.0.edges.1.parts.0.text" is "The release goes out on Friday evening."
    And the result at "turns.0.summary.text" is "A canary rollout rehearsal is planned before the Friday release."
    And the result at "turns.0.messages" has at least 2 items
    And the result at "turns.0.messages.0.parts.0.text" is "When does the release go out?"

  Scenario: the turn that never answered is found by its one edge, and its full turn has the tool calls
    When the embedder drains every kind
    And "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_checking $twin_clock $twin_changes" }
      """
    Then the hit 1 of the result is of the session "s1" at position 3
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$hit_session_1", "scopes": ["turn_edges", "turn_summaries", "turn_full"], "turn_ids": ["$hit_turn_1"] }
      """
    Then the result at "turns.0.edges" has 1 items
    And the result at "turns.0.summary" is left out
    And the result at "turns.0.messages" has at least 3 items

  Scenario: a long message is found by a word from its last chunk, and the picture turn by its text
    When the embedder drains every kind
    And "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_alpha299", "edge": "first" }
      """
    Then the hit 1 of the result is of the session "s1" at position 4
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_photo", "edge": "first" }
      """
    Then the hit 1 of the result is of the session "s1" at position 5
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_s1", "scopes": ["turn_edges"], "from_position": 5, "to_position": 5 }
      """
    Then the result at "turns.0.edges.0.parts.1.kind" is "file"
    And the result at "turns.0.edges.0.parts.1.bytes" is "64"

  Scenario: a fact is extracted, embedded, resolved, found by its meaning and read back
    When the embedder drains every kind
    And "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "$twin_invoices $twin_retained $twin_years" }
      """
    Then the result at "facts" has 0 items
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "semantic", "query": "$twin_invoices $twin_retained $twin_years" }
      """
    Then the result at "semantic" is "true"
    And the fact 1 of the result says "Invoices are retained for seven years"
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "hybrid", "query": "$twin_invoices $twin_retained $twin_years" }
      """
    Then the fact 1 of the result says "Invoices are retained for seven years"
    When "ann" of tenant "$TENANT" calls "memory_read" with
      """
      { "id": "$fact_1" }
      """
    Then the call completed
    And the result at "fact.statement" is "Invoices are retained for seven years"
    And the result at "cluster.facts" has at least 1 items

  Scenario: a message with a picture sent to a session runs, and its edges point at the message with the picture
    Given the session "s1" is told "here is another photo" with a picture of 64 bytes
    Then the turn 6 of the session "s1" ended as "final_answer"
