Feature: The text units of extracted files (session_file_units), whatever database sits behind the repository port
  Derived data: one row per page, slide or sheet of a file. A unit's id is the owner id of its vectors and jobs, which go with it
  (packages/sessions/src/repositories/FileUnits.ts)

  Scenario Outline: a file's units read back in order, by range (<database>, from <from> to <to>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" has 4 units
    Then the units of "a" from <from> to <to> are "<listed>"

    Examples:
      | database | from | to | listed  |
      | libsql   | 0    | 3  | 0,1,2,3 |
      | libsql   | 1    | 2  | 1,2     |
      | libsql   | 3    | 9  | 3       |
      | sqlite   | 0    | 3  | 0,1,2,3 |
      | sqlite   | 1    | 2  | 1,2     |
      | sqlite   | 3    | 9  | 3       |
      | postgres | 0    | 3  | 0,1,2,3 |
      | postgres | 1    | 2  | 1,2     |
      | postgres | 3    | 9  | 3       |

  Scenario Outline: a unit reads back as it was and is counted (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" has 2 units
    Then the unit 1 of "a" reads back as it was
    And "a" counts 2 units

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: replacing a file's units drops the old ones with their vectors and jobs (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" has 2 units
    And every unit of "a" has a vector and a job
    When the units of "a" are replaced by 1 unit
    Then "a" counts 1 units
    And no vector or job is left of the old units

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: removing the units <how> takes their vectors and jobs (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" has 2 units
    And every unit of "a" has a vector and a job
    When the units are removed <how>
    Then "a" counts 0 units
    And no vector or job is left of the old units

    Examples:
      | database | how                 |
      | libsql   | for the file        |
      | libsql   | for the session     |
      | libsql   | with the session    |
      | sqlite   | for the file        |
      | sqlite   | for the session     |
      | sqlite   | with the session    |
      | postgres | for the file        |
      | postgres | for the session     |
      | postgres | with the session    |

  Scenario Outline: a file has one unit at each index (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" has 1 units
    Then a second unit at index 0 of "a" is refused

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: the extraction claim takes a waiting file once, retakes it when the lease ends, and gives up past the limit (<database>, <tries> tries, claims at minutes <first> and <second>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" waits for extraction with <tries> tries
    When extraction is claimed at minute <first> under a limit of 3
    And extraction is claimed at minute <second> under a limit of 3
    Then the last claim took <taken> and the file "a" is "<state>" after <after> tries

    Examples:
      | database | tries | first | second | taken | state      | after |
      | libsql   | 0     | 0     | 5      | 0     | extracting | 0     |
      | libsql   | 0     | 0     | 11     | 1     | extracting | 1     |
      | libsql   | 2     | 0     | 11     | 0     | failed     | 3     |
      | libsql   | 3     | 0     | 1      | 0     | failed     | 3     |
      | sqlite   | 0     | 0     | 5      | 0     | extracting | 0     |
      | sqlite   | 0     | 0     | 11     | 1     | extracting | 1     |
      | sqlite   | 2     | 0     | 11     | 0     | failed     | 3     |
      | sqlite   | 3     | 0     | 1      | 0     | failed     | 3     |
      | postgres | 0     | 0     | 5      | 0     | extracting | 0     |
      | postgres | 0     | 0     | 11     | 1     | extracting | 1     |
      | postgres | 2     | 0     | 11     | 0     | failed     | 3     |
      | postgres | 3     | 0     | 1      | 0     | failed     | 3     |

  Scenario Outline: a unit's vector is a candidate of a search only while its file is live (<database>, file <state>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And the file "a" has 2 units
    And every unit of "a" has a vector and a job
    And the file "a" is <state>
    Then a search of the tenant's file units ranks <ranked> of them

    Examples:
      | database | state   | ranked |
      | libsql   | live    | 2      |
      | libsql   | removed | 0      |
      | sqlite   | live    | 2      |
      | sqlite   | removed | 0      |
      | postgres | live    | 2      |
      | postgres | removed | 0      |
