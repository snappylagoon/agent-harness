Feature: MikroORM behind the repository ports: what an ORM with an identity map and a flush must not do
  The conformance scenarios (storage_backends.feature) hold for every ORM. These are the ones only MikroORM can get wrong:
  its identity map, its flush, its entity classes. The adapter is packages/storage/src/orm/mikro/ (MikroORM, over libSQL by default; SQLite and PostgreSQL are packages)

  Scenario: a unit reads what another connection committed, not a copy it kept
    Given a mikro store with a session titled "first title"
    And a second connection to the mikro store
    When the first connection reads the session and commits
    And the second connection retitles the session to "second title" and commits
    And the first connection reads the session again
    Then the first read still shows "first title"
    And the second read shows "second title"
    And the two reads are different objects
    And MikroORM's identity map holds nothing

  Scenario: a rolled-back unit's rows do not appear in the next unit
    Given a mikro store with a session titled "kept"
    When the first connection adds a session titled "rolled back", reads it back, and rolls back
    Then the first connection finds only the session titled "kept"
    And MikroORM's identity map holds nothing

  Scenario: a record handed in as a plain object is stored and read back as a plain object
    Given a mikro store with no sessions
    When the first connection writes a session and a turn made of plain objects, and commits
    Then the record handed in is still a plain object with the fields it had
    And the second connection reads them back as plain objects, not entity class instances
    And the dates, the unicode text and the JSON, a Date and bytes inside it included, are intact

  Scenario: claim is atomic when both connections read the turn before either claims it
    Given a mikro store with a pending turn
    And a second connection to the mikro store
    When both connections read the turn, then the first claims it and commits, then the second claims it
    Then exactly one claim won
    And the turn is held by the first worker, from a claim that kept its start time

  Scenario: a claim shows on the turn the unit already loaded
    Given a mikro store with a pending turn
    When the first connection loads the turn, claims it, and looks at the loaded turn
    Then the loaded turn is running and held by "worker-0"

  Scenario: a record changed after add is stored only by save
    Given a mikro store with a session titled "as added"
    When the session is changed to "changed" and the unit commits without a save
    Then the stored session is titled "as added"
    When the session is saved after being changed to "saved"
    Then the stored session is titled "saved" and its updatedAt moved on
    And saving a session that was never added changes nothing and does not fail

  Scenario: every field of a record is a property of its entity, and the other way round
    Given a mikro store with no sessions
    Then no record field lacks an entity property and no entity property lacks a record field

  Scenario: the postgres and sqlite drivers are loaded only when chosen, and the default storage needs neither
    Then opening the default storage loads no PostgreSQL or SQLite driver
    And opening a SQLite store loads the SQLite driver and still no PostgreSQL one
    And opening a PostgreSQL store loads the PostgreSQL driver

  Scenario: a database whose package is not installed says how to install it
    Then asking for a database whose package is not installed fails telling how to install it

  Scenario Outline: a libSQL server URL is refused early, saying why (<url>)
    Then opening "<url>" fails saying a libSQL server is not supported

    Examples:
      | url                       |
      | http://localhost:8080     |
      | https://db.example.com    |
      | ws://localhost:8080       |
      | wss://db.example.com      |
      | libsql://db.example.com   |
