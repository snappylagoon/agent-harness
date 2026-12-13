Feature: Search is built on turn edges, vectors and an embedding queue, the same on every database

  A turn's first and last message are pointed at by edges (never copied). Anything embedded keeps its vectors in one table, each
  with its own model and size, and a queue per owner tracks retries and give-up. Visibility, supersession and boundary stay the
  owner's and the session's: nothing is copied onto a vector. Memory facts keep their vector and their tries there too.

  Scenario Outline: a turn of one message has one edge, a pointer with no text (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a pending turn is committed
    When the turn's only message "m-1" is written with its edges
    Then the second connection reads one edge of the turn, "first" pointing at "m-1", holding no text

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn of two messages has a first and a last edge, listed with its session by visibility (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's messages "m-1" and "m-2" are written with their edges
    Then the edges of the session read as its owner are "first:m-1, last:m-2"
    And the edges of the session read as another person are ""
    And the edges of the session read as another tenant are ""

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: the database refuses an edge onto a message that is not there (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    Then an edge onto a message that is not there is refused

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn summary carries its tenant and session and is read back by them (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a pending turn is committed
    When a summary of the turn is written
    Then the second connection reads the summary of the turn with its tenant and its session
    And the summaries of the session are 1

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: an owner has many vectors and a scan compares one model at one size, bounded (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the "memory_fact" "fact-1" is given 2 vectors of the model "model-a" and 3 dimensions
    And the "memory_fact" "fact-1" is given 1 vectors of the model "model-b" and 3 dimensions
    And the "memory_fact" "fact-1" is given 1 vectors of the model "model-c" and 4 dimensions
    And the "memory_fact" "fact-2" is given 1 vectors of the model "model-a" and 3 dimensions
    Then the "memory_fact" "fact-1" has 4 vectors
    And a scan of "memory_fact" vectors of the model "model-a" at 3 dimensions, at most 10, finds 3
    And a scan of "memory_fact" vectors of the model "model-a" at 3 dimensions, at most 2, finds 2
    And a scan of "memory_fact" vectors of the model "model-b" at 3 dimensions, at most 10, finds 1
    And a scan of "memory_fact" vectors of the model "model-c" at 4 dimensions, at most 10, finds 1
    And a scan of "memory_fact" vectors of the model "model-a" at 4 dimensions, at most 10, finds 0
    And a scan of "edge" vectors of the model "model-a" at 3 dimensions, at most 10, finds 0
    And a scan as another person of "memory_fact" vectors of the model "model-a" at 3 dimensions finds 0
    And a scan as the owner of "memory_fact" vectors of the model "model-a" at 3 dimensions finds 3
    When the vectors of the "memory_fact" "fact-1" are deleted
    Then the "memory_fact" "fact-1" has 0 vectors
    And the "memory_fact" "fact-2" has 1 vectors

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a vector written again for the same owner, model, part and chunk replaces it (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the "memory_fact" "fact-1" is given 1 vectors of the model "model-a" and 3 dimensions
    And the "memory_fact" "fact-1" is given 1 vectors of the model "model-a" and 3 dimensions
    Then the "memory_fact" "fact-1" has 1 vectors

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: the queue claims the oldest pending jobs, counts tries, gives up and queues again by model (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the "edge" owners "job-a, job-b, job-c" are queued for the model "model-a"
    Then a claim of 2 "edge" jobs with at most 3 attempts returns "job-a, job-b"
    When a failed try is recorded on the "edge" owner "job-a" for the model "model-a" with at most 2 attempts
    Then the "edge" job "job-a" has 1 attempts and the state "pending"
    When a failed try is recorded on the "edge" owner "job-a" for the model "model-a" with at most 2 attempts
    Then the "edge" job "job-a" has 2 attempts and the state "given_up"
    And a claim of 5 "edge" jobs with at most 3 attempts returns "job-b, job-c"
    When the "edge" owner "job-b" is marked done
    Then the jobs of the tenant are 1 pending, 1 done and 1 given up
    When the jobs are queued again for the model "model-b"
    Then 3 jobs were queued again
    And the jobs of the tenant are 3 pending, 0 done and 0 given up
    And the "edge" job "job-a" has 0 attempts and the state "pending"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: two connections that claim while both hold take different jobs where the database can skip locked rows (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a pending turn is committed
    And the "edge" owners "job-a, job-b" are queued for the model "model-a"
    When both connections claim one "edge" job each and hold it until both have claimed
    Then where the database can skip locked rows the two jobs are different

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a fact is claimed until it has a vector and a cluster, and not after its tries are used up (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a fact is committed
    Then claiming facts with at most 3 attempts finds 1
    When the fact is given a vector of the model "model-a"
    Then claiming facts with at most 3 attempts finds 1
    When the fact is put in a cluster
    Then claiming facts with at most 3 attempts finds 0

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a fact given up on stays in the status, and queued again it is waiting once more (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a fact is committed
    When 3 failed tries are recorded on the fact with at most 3 attempts
    Then claiming facts with at most 3 attempts finds 0
    And the embedding status of the tenant is 1 pending, 0 given up and no vector
    When 2 failed tries are recorded on the fact with at most 5 attempts
    Then the embedding status of the tenant is 0 pending, 1 given up and no vector
    When the facts are queued again for the model "model-a"
    Then 1 facts were queued again
    And the embedding status of the tenant is 1 pending, 0 given up and no vector

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a change of model drops a fact's vector and its tries, and only that fact's (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And a fact is committed
    When the fact is given a vector of the model "model-a"
    Then the embedding status of the tenant is 0 pending, 0 given up and "model-a" 1
    When the facts are queued again for the model "model-a"
    Then 0 facts were queued again
    When the facts are queued again for the model "model-b"
    Then 1 facts were queued again
    And the embedding status of the tenant is 1 pending, 0 given up and no vector

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: deleting a session removes its edges, summaries, facts, vectors and jobs (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a turn with two messages, a summary and a fact, each embedded and queued, is committed
    When the first connection deletes the session and commits
    Then nothing of the turn's edges, summary or fact, nor their vectors and jobs, is left

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: removing a fact removes its vector and its job and no one else's (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a turn with two messages, a summary and a fact, each embedded and queued, is committed
    When the first connection removes the fact and commits
    Then the fact's vector and job are gone and the edges' and the summary's stay

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: removing a turn's edges and summaries removes their vectors and jobs and not the fact's (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a turn with two messages, a summary and a fact, each embedded and queued, is committed
    When the first connection removes the turn's edges and summaries and commits
    Then the edges' and the summary's vectors and jobs are gone and the fact's stay

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: branching from a message copies the turn, its messages and its edges into a new session (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And the turn's messages "m-1" and "m-2" are written with their edges
    When the turn ends and its answer "m-2" is branched into a new session
    Then the new session reads back with its own turn, both messages and both edges

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |
