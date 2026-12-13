Feature: What only a PostgreSQL server gives the storage: row locks, SKIP LOCKED, concurrent units, a lost connection, schemas
  MikroORM over PostgreSQL (packages/storage-mikro-postgres) must USE what SQLite cannot do: a unit is a transaction on a connection
  of its own, `get(id, { lock: true })` is `SELECT ... FOR UPDATE` and `claimNext` is `FOR UPDATE SKIP LOCKED`. These
  scenarios run against a real server (tests/bdd/storage/postgres.ts), several units truly at once in this one process.

  Scenario: a locking read holds the row until its unit commits (mikro over postgres)
    Given a PostgreSQL store with a committed session
    When the first unit reads the session with a lock
    And the second unit starts a locking read of the same session
    Then the second unit is still waiting after 400 ms
    And a third unit reads the session without a lock and is not held up
    When the first unit commits
    Then the second unit's read completes after the first unit's commit
    And the second unit waited at least 350 ms

  Scenario: claimNext skips the turns other units hold, and each turn is claimed exactly once (mikro over postgres)
    Given a PostgreSQL store with 12 pending turns
    When 4 units each claim the next turn and hold it
    Then every one of the 4 units got a different turn without waiting for another
    When the 4 units commit
    And 4 units claim the next turn, committing each, until none is left
    Then every one of the 12 turns was claimed exactly once

  Scenario: units writing at the same time lose nothing and keep each turn's order (mikro over postgres)
    Given a PostgreSQL store with 6 running turns
    When 12 units each write 20 messages and their journal marks, 2 units to a turn, committing every 4
    Then each of the 6 turns holds its 40 messages in sequence order, none lost
    And each turn's journal marks reach 39

  Scenario: a lost connection is recognised, and the unit goes on after a rollback (mikro over postgres)
    Given a PostgreSQL store with a committed session
    When the first unit reads the session
    And the server terminates the backend of every open transaction
    Then the first unit's next statement fails with an error that lostConnection recognises
    And an ordinary constraint error is not taken for a lost connection
    When the first unit rolls back
    Then the first unit reads the session again, on a new connection

  Scenario: two schemas in one database stay isolated (mikro over postgres)
    Given a PostgreSQL database with the schemas "alpha" and "beta"
    When the "alpha" store writes a session type "chat" named "Alpha chat"
    Then the "beta" store has no session type "chat"
    When the "beta" store writes a session type "chat" named "Beta chat"
    Then the "alpha" store reads the session type "chat" as "Alpha chat"
    And the "beta" store reads the session type "chat" as "Beta chat"
    And each schema holds its own session tables and the database's public schema holds none
