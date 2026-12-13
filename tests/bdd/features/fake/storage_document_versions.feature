Feature: The history of the file-backed documents (document_versions), whatever database sits behind the repository port
  Full content per version, appended atomically: the next number, no row for an unchanged hash, one row per racing change
  (packages/sessions/src/repositories/DocumentVersions.ts)

  Scenario Outline: an append takes the next version number and an unchanged hash is not a version (<database>, <labels>)
    Given a "<database>" store through the "mikro" ORM
    When the contents "<labels>" are appended in turn to the history of document "doc"
    Then the appends answered "<answers>" and the history of "doc" newest first is "<history>"

    Examples:
      | database | labels | answers | history     |
      | libsql   | A,B    | 1,2     | 2:B,1:A     |
      | libsql   | A,A    | 1,none  | 1:A         |
      | libsql   | A,B,A  | 1,2,3   | 3:A,2:B,1:A |
      | sqlite   | A,B    | 1,2     | 2:B,1:A     |
      | sqlite   | A,A    | 1,none  | 1:A         |
      | sqlite   | A,B,A  | 1,2,3   | 3:A,2:B,1:A |
      | postgres | A,B    | 1,2     | 2:B,1:A     |
      | postgres | A,A    | 1,none  | 1:A         |
      | postgres | A,B,A  | 1,2,3   | 3:A,2:B,1:A |

  Scenario Outline: a history page is newest first, starts after its cursor and carries no content (<database>)
    Given a "<database>" store through the "mikro" ORM
    When the contents "A,B,C" are appended in turn to the history of document "doc"
    Then the page of "doc" of 2 versions after version 3 is "2:B,1:A" without content

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: two connections racing on one document leave consecutive versions and no equal neighbours (<database>, <first> and <second>)
    Given a "<database>" store through the "mikro" ORM
    And a second connection to the same store
    When both connections append their content to the history of document "doc" at the same time, "<first>" and "<second>"
    Then the history of "doc" has <rows> consecutive versions and no equal neighbours

    Examples:
      | database | first | second | rows |
      | libsql   | X     | Y      | 2    |
      | libsql   | X     | X      | 1    |
      | sqlite   | X     | Y      | 2    |
      | sqlite   | X     | X      | 1    |
      | postgres | X     | Y      | 2    |
      | postgres | X     | X      | 1    |

  Scenario Outline: an append that loses the version number to another writer is retried (<database>)
    Given a "<database>" store through the "mikro" ORM
    When the contents "A" are appended in turn to the history of document "doc"
    And "B" is appended to the history of document "doc" after a stale read of its latest version
    Then the stale append got version 2 after 2 reads and the history of "doc" newest first is "2:B,1:A"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a blob is stored once by its hash (<database>)
    Given a "<database>" store through the "mikro" ORM
    When the texts "first" then "second" are put under one blob hash
    Then that blob hash reads back "first" and an unknown hash reads back nothing

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: pruning keeps the latest, the newest and the restored-from, drops abandoned keys and orphan blobs (<database>)
    Given a "<database>" store through the "mikro" ORM
    When old histories are seeded and pruned to keep 2 versions of up to 1 day
    Then the versions left of "old" are "5,4,2" and of "gone" are "" and of "fresh" are "2,1"
    And the blobs left are "b2,b4,b5"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |
