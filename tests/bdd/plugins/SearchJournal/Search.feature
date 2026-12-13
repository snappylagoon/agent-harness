Feature: A session writes what search needs: edges, embedding jobs, and a summary of each turn when its type asks for one
  A turn is pointed at by its first and its last message. With a search embedding model on the host the edges (and the summaries)
  are queued for embedding, and nothing in a turn calls an embedding model. A session type may switch on a summary of each turn,
  made by a side call once the answer is final, on the active timeline, stored whole (the host's screen, when it has one, only redacts it). A summary that
  cannot be made never changes the turn. The models are scripted.

  Background:
    Given the side call "summaries.turn" runs on "summarizer:scripted"
    And the memory embedder is "fake:embed"

  Scenario: a turn with a tool call in the middle gets its edges, and no job is queued without any embedding (the one setting is also the memory embedder)
    Given the memory has no embedder
    And the agent may use only the tools "current_time"
    And the provider "fake" replies:
      """
      - { tools: [{ name: current_time, input: { timezone: UTC } }] }
      - "It is noon."
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "what time is it?"
    Then the turn ended as "final_answer"
    And the turn 1 of the session "s1" has the edges "first:user, last:assistant"
    And the tenant has 0 embedding jobs queued for "edge"
    And the session "s1" holds 0 turn summaries

  Scenario: with a search model every edge is queued and nothing embeds in the turn
    Given the host searches sessions with the embedding model "fake:embed"
    And the agent may use only the tools "current_time"
    And the provider "fake" replies:
      """
      - { tools: [{ name: current_time, input: { timezone: UTC } }] }
      - "It is noon."
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "what time is it?"
    Then the turn ended as "final_answer"
    And the tenant has 2 embedding jobs queued for "edge"
    And the queued jobs of the tenant are for the model "fake:embed"
    And the tenant has no vector and the embedding model was not called

  Scenario: a regenerated turn is a new turn with edges of its own
    Given the host searches sessions with the embedding model "fake:embed"
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "The first answer."
      - "The second answer."
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "tell me something"
    And "ann" regenerates the first answer of the session "s1"
    Then the session "s1" holds 2 turns
    And the turn 1 of the session "s1" has the edges "first:user, last:assistant"
    And the turn 2 of the session "s1" has the edges "first:user, last:assistant"
    And the tenant has 4 embedding jobs queued for "edge"

  Scenario: a session type that asks for turn summaries gets one per turn, screened, on its active timeline, with its tenant and session
    Given the chat sessions keep a summary of each turn
    And the host searches sessions with the embedding model "fake:embed"
    And the host screens text by hiding "alice@example.com"
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "I will mail alice@example.com."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"The person asked to mail alice@example.com and was told it will be done."}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "please mail alice@example.com"
    Then the turn ended as "final_answer"
    And the session "s1" holds 1 turn summaries
    And the turn summary of the session "s1" reads "The person asked to mail [hidden] and was told it will be done."
    And the turn summary of the session "s1" is on its active timeline, with its tenant and session, made by a model of "summarizer"
    And the tenant has 1 embedding jobs queued for "turn_summary"
    And the provider "summarizer" was asked 1 times

  Scenario: a session type that does not ask for turn summaries makes no side call and writes none
    Given the host screens text by hiding "x"
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "Done."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"never asked for"}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "do it"
    Then the turn ended as "final_answer"
    And the session "s1" holds 0 turn summaries
    And the provider "summarizer" was asked 0 times

  Scenario: a summary the model cannot make leaves the turn as it was
    Given the chat sessions keep a summary of each turn
    And the host screens text by hiding "x"
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "Here is the answer."
      """
    And the provider "summarizer" replies:
      """
      - "this is not json"
      - "still not json"
      - "nor this"
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "answer me"
    Then the turn ended as "final_answer"
    And the answer of turn 1 is "Here is the answer."
    And the session "s1" holds 0 turn summaries
    And an operation of "summaries.turn" failed during the turns
    And the turn 1 of the session "s1" has the edges "first:user, last:assistant"

  Scenario: a host with no screen keeps the summary as it is
    Given the chat sessions keep a summary of each turn
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "Here is the answer."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"The person asked and was answered."}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "answer me"
    Then the turn ended as "final_answer"
    And the session "s1" holds 1 turn summaries
    And the turn summary of the session "s1" reads "The person asked and was answered."
