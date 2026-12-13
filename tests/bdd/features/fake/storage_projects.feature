Feature: Projects, their repos, bindings and people (projects, project_repos, session_projects, project_people), whatever database sits behind the repository port
  The ports are in packages/sessions/src/repositories/Projects.ts

  Scenario Outline: a project reads back with its repos in order (<database>)
    Given a "<database>" store through the "mikro" ORM
    When project "alpha" of tenant "acme" is created with repos "web,api"
    Then project "alpha" of tenant "acme" reads back with repos "web,api"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a slug is unique per tenant and a repo name per project (<database>, <what>)
    Given a "<database>" store through the "mikro" ORM
    When project "alpha" of tenant "acme" is created with repos "web"
    Then storing a second project "<slug>" of tenant "<tenant>" with repo "<repo>" is "<answer>"

    Examples:
      | database | what          | slug  | tenant | repo | answer   |
      | libsql   | same slug     | alpha | acme   | web  | refused  |
      | libsql   | other tenant  | alpha | other  | web  | accepted |
      | libsql   | other slug    | beta  | acme   | web  | accepted |
      | sqlite   | same slug     | alpha | acme   | web  | refused  |
      | sqlite   | other tenant  | alpha | other  | web  | accepted |
      | sqlite   | other slug    | beta  | acme   | web  | accepted |
      | postgres | same slug     | alpha | acme   | web  | refused  |
      | postgres | other tenant  | alpha | other  | web  | accepted |
      | postgres | other slug    | beta  | acme   | web  | accepted |

  Scenario Outline: a second repo of the same name in one project is refused (<database>)
    Given a "<database>" store through the "mikro" ORM
    When project "alpha" of tenant "acme" is created with repos "web"
    Then adding the repo "<name>" to project "alpha" of tenant "acme" is "<answer>"

    Examples:
      | database | name | answer   |
      | libsql   | web  | refused  |
      | libsql   | api  | accepted |
      | sqlite   | web  | refused  |
      | sqlite   | api  | accepted |
      | postgres | web  | refused  |
      | postgres | api  | accepted |

  Scenario Outline: an update with a stale updatedAt reports a conflict (<database>)
    Given a "<database>" store through the "mikro" ORM
    When project "alpha" of tenant "acme" is created with repos "web"
    Then renaming project "alpha" of tenant "acme" answers "true" with the current token and "false" with the stale one

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a session binding and a person round trip, and removing the project removes them (<database>)
    Given a "<database>" store through the "mikro" ORM
    When project "alpha" of tenant "acme" is created with repos "web"
    And session "s1" and person "ann" are bound to project "alpha" of tenant "acme"
    Then the binding of session "s1" and the role of "ann" in project "alpha" of tenant "acme" read back, and removing the project leaves none

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |
