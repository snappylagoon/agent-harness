Feature: The journal writes a turn's edges and queues them for embedding, the same on every database

  A turn is pointed at by two edges: the first is the turn's first message, the last is the final assistant answer, or the last
  user message when the turn never answered. An edge holds a role and a message id, never text. The journal writes the first edge
  when the turn starts and the last when it ends, and a resumed turn moves its last edge at its new end. With a search embedding
  model each edge, and each turn summary, is queued for embedding; with none nothing is queued.

  Scenario Outline: a turn with a tool call in the middle has a first edge and a last edge, the request and the answer (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "what time is it in Lisbon?" }
      """
    Then the edges of the turn are "first:m1"
    When the journal commits:
      """
      - { id: m2, role: assistant, text: "let me check", tool: current_time }
      - { id: m3, role: tool, text: "12:00 UTC" }
      - { id: s1, role: step, text: "a title" }
      - { id: m4, role: assistant, text: "It is noon in Lisbon." }
      """
    And the turn ends as "final_answer" and its edges are written
    Then the edges of the turn are "first:m1, last:m4"
    And the last edge of the turn points at a message of the role "assistant"
    And no edge of the turn holds any text of its messages
    And every edge of the turn carries its tenant and its session

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn that was canceled before it answered has the first edge only (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "start a long job" }
      - { id: s1, role: step, text: "a title" }
      """
    And the turn ends as "canceled" and its edges are written
    Then the edges of the turn are "first:m1"
    And every edge of the turn carries its tenant and its session

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn that never answered ends at its last user message, a steer included (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "find the report" }
      - { id: m2, role: assistant, tool: search }
      - { id: m3, role: tool, text: "three results" }
      - { id: m4, role: user, text: "actually, only last year" }
      - { id: m5, role: assistant, tool: search }
      """
    And the turn ends as "failed" and its edges are written
    Then the edges of the turn are "first:m1, last:m4"
    And the last edge of the turn points at a message of the role "user"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a steering message before the answer does not change the ends of an answered turn (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "find the report" }
      - { id: m2, role: assistant, tool: search }
      - { id: m3, role: tool, text: "three results" }
      - { id: m4, role: user, text: "only last year" }
      - { id: m5, role: assistant, text: "Here is the report of last year." }
      """
    And the turn ends as "final_answer" and its edges are written
    Then the edges of the turn are "first:m1, last:m5"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn whose only user message is its first has one edge, though it asked for tools (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "hello" }
      - { id: m2, role: assistant, tool: current_time }
      - { id: m3, role: tool, text: "12:00 UTC" }
      """
    And the turn ends as "exhausted" and its edges are written
    Then the edges of the turn are "first:m1"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a resumed turn moves its last edge at its new end and leaves the first edge alone (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened with the search model "fake:embed"
    When the journal commits:
      """
      - { id: m1, role: user, text: "deploy it" }
      - { id: m2, role: assistant, text: "I need approval first", tool: deploy }
      """
    And the turn waits as "awaiting_input"
    Then the edges of the turn are "first:m1"
    When the turn is taken up again by a new journal
    And the journal commits:
      """
      - { id: m3, role: tool, text: "approved" }
      - { id: m4, role: assistant, text: "Deployed." }
      """
    And the turn ends as "final_answer" and its edges are written
    Then the edges of the turn are "first:m1, last:m4"
    And the embedding jobs of the turn's edges are "first:fake:embed, last:fake:embed"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: the last edge is written again at the end of the turn, and the old one's vectors go with it (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened with the search model "fake:embed"
    When the journal commits:
      """
      - { id: m1, role: user, text: "first question" }
      - { id: m2, role: assistant, text: "a first answer" }
      """
    And the turn ends as "final_answer" and its edges are written
    And the last edge of the turn has been embedded
    Then the last edge of the turn has 1 vectors
    When the turn is taken up again by a new journal
    And the journal commits:
      """
      - { id: m3, role: assistant, text: "a better answer" }
      """
    And the turn ends as "final_answer" and its edges are written
    Then the edges of the turn are "first:m1, last:m3"
    And the last edge of the turn has 0 vectors
    When the turn ends as "final_answer" and its edges are written
    Then the edges of the turn are "first:m1, last:m3"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: edges are queued for embedding only when the host has a search model (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      - { id: m2, role: assistant, text: "answer" }
      """
    And the turn ends as "final_answer" and its edges are written
    Then the edges of the turn are "first:m1, last:m2"
    And the turn has no embedding job at all
    And the turn has no vector

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: with a search model each edge is queued, and nothing is embedded by the journal (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened with the search model "fake:embed"
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      - { id: m2, role: assistant, text: "answer" }
      """
    And the turn ends as "final_answer" and its edges are written
    Then the embedding jobs of the turn's edges are "first:fake:embed, last:fake:embed"
    And the turn has no vector

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn summary is written with its session and tenant and queued with a search model (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn that keeps its summary is opened with the search model "fake:embed"
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      - { id: m2, role: assistant, text: "answer" }
      """
    And the journal commits the turn summary "The person asked a question and was answered."
    Then the summary of the turn on its timeline reads "The person asked a question and was answered."
    And the summary of the turn was produced by "summarizer:scripted"
    And the session holds 0 turn summaries on another timeline
    And an embedding job is queued for the summary of the turn with the model "fake:embed"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn summary goes through the host's screen as a stored failure detail does (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn that keeps its summary is opened, its screen hiding "alice@example.com"
    When the journal commits:
      """
      - { id: m1, role: user, text: "mail alice@example.com" }
      """
    And the journal commits the turn summary "The person asked to mail alice@example.com."
    Then the summary of the turn on its timeline reads "The person asked to mail [hidden]."

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: with no screen a turn summary is stored as it is, and queued (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn that keeps its summary is opened with no screen
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      """
    And the journal commits the turn summary "The person asked to mail alice@example.com."
    Then the summary of the turn on its timeline reads "The person asked to mail alice@example.com."

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn summary is stored whole, however long, with or without a screen (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn that keeps its summary is opened <screen>
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      """
    And the journal commits a turn summary of <length> characters
    Then the summary of the turn on its timeline is the text of <length> characters, whole

    Examples:
      | orm   | database | screen                   | length |
      | mikro | libsql   | with no screen           | 501    |
      | mikro | libsql   | with no screen           | 1501   |
      | mikro | libsql   | with no screen           | 50000  |
      | mikro | sqlite   | with no screen           | 1501   |
      | mikro | sqlite   | with no screen           | 50000  |
      | mikro | postgres | with no screen           | 1501   |
      | mikro | postgres | with no screen           | 50000  |
      | mikro | libsql   | with a screen hiding "zz" | 50000  |
      | mikro | sqlite   | with a screen hiding "zz" | 50000  |
      | mikro | postgres | with a screen hiding "zz" | 50000  |

  Scenario Outline: a screen redacts a long summary in full and cuts nothing (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn that keeps its summary is opened, its screen hiding "alice@example.com"
    When the journal commits:
      """
      - { id: m1, role: user, text: "mail alice@example.com" }
      """
    And the journal commits the turn summary "alice@example.com wrote and then wrote again. alice@example.com asked for a very long and detailed reply about the quarterly plan, which went on for much more than a few words: first the budget, then the hiring, then the roadmap, then the risks, then the dates, then the owners, then the open questions, then the decisions that were taken, and finally alice@example.com thanked everyone who had joined the call and said the notes would follow soon, in a message that would be sent to alice@example.com once the notes were ready."
    Then the summary of the turn on its timeline reads "[hidden] wrote and then wrote again. [hidden] asked for a very long and detailed reply about the quarterly plan, which went on for much more than a few words: first the budget, then the hiring, then the roadmap, then the risks, then the dates, then the owners, then the open questions, then the decisions that were taken, and finally [hidden] thanked everyone who had joined the call and said the notes would follow soon, in a message that would be sent to [hidden] once the notes were ready."

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a screen that fails stores no summary and no embedding job (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn that keeps its summary is opened, its screen failing
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      """
    And the journal commits the turn summary "The person asked a question."
    Then the session holds 0 turn summaries
    And the turn has no embedding job at all
    And a warning says the summary of the turn is not kept

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a session summary is stored and read back whole (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    Then a session summary of 50000 characters is stored and read back whole

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario: a failure detail is still bounded: the stored-text rule does not reach it
    Then a failure detail holding a text of 5000 characters is bounded to 500 with the screen as before
    And a failure detail with free text and no screen drops the text as before

  Scenario Outline: a turn keeps the summary it has: a second one is not written (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a summary of the turn is already stored on its timeline
    And a journal of the turn that keeps its summary is opened, its screen hiding "x"
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      """
    And the journal commits the turn summary "a second summary"
    Then the summary of the turn on its timeline reads "the first"
    And the session holds 1 turn summaries

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a journal not asked to keep summaries writes none (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a journal of the turn is opened
    When the journal commits:
      """
      - { id: m1, role: user, text: "question" }
      """
    And the journal commits the turn summary "A summary that is not asked for."
    Then the session holds 0 turn summaries

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |
