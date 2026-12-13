Feature: What the embedder needs of search storage is the same on every database

  After a model change an owner is embedded again and keeps only the new model's vectors; owners are counted by model for the
  admin status; a done job keeps a note of what was skipped; a turn summary is read back as an embedding owner; and the facts
  that wait for a cluster are claimed, oldest first, skipping rows another connection holds.

  Scenario Outline: another model's vectors are removed after a re-embed, and owners are counted by model (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the "edge" "turn-1:first" is given 3 vectors of the model "model-a" and 3 dimensions
    And the "edge" "turn-1:first" is given 2 vectors of the model "model-b" and 3 dimensions
    And the "edge" "turn-2:first" is given 1 vectors of the model "model-a" and 3 dimensions
    Then the "edge" owners of the tenant by model are "model-a=2, model-b=1"
    When the "edge" "turn-1:first" keeps only the vectors of the model "model-b"
    Then the "edge" "turn-1:first" has 2 vectors
    And the "edge" owners of the tenant by model are "model-a=1, model-b=1"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a done job keeps a note of what was skipped (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the "edge" owners "job-a" are queued for the model "model-a"
    And the "edge" owner "job-a" is marked done noting "part 1 image: unsupported_media"
    Then the "edge" job "job-a" is done and notes "part 1 image: unsupported_media"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn summary is read back as an embedding owner by its id (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    Then a summary of "the user asked, the agent answered" is written and read back as an embedding owner

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: facts with no cluster are claimed oldest first, with or without a vector, of one tenant (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    And 3 facts with no cluster are committed, one of them with a vector
    Then claiming the facts with no cluster, at most 2, finds 2, the oldest first, vector or not
    And claiming the facts with no cluster of another tenant finds 0

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: two connections that claim facts with no cluster while both hold take different facts where the database can skip locked rows (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a pending turn is committed
    And 3 facts with no cluster are committed, one of them with a vector
    When both connections claim one fact with no cluster each and hold it until both have claimed
    Then where the database can skip locked rows the two facts are different

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |
