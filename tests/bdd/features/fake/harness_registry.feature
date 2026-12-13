Feature: The harnesses a deployment has
  A name that arrives as data, such as a session type's setting, is checked against what can really run

  Scenario: our own loop is always there, and the coding CLIs are added beside it
    Given a registry with the coding CLIs registered
    Then the registered harnesses are "own, claude_code, pi, codex"

  Scenario: our own loop runs inside the agent, so there is no process to build
    Given a registry with the coding CLIs registered
    When I build the harness "own"
    Then it is our own loop

  Scenario Outline: a coding CLI is built as a harness that needs a filesystem
    Given a registry with the coding CLIs registered
    When I build the harness "<cli>"
    Then it is a coding CLI that needs a filesystem

    Examples:
      | cli         |
      | claude_code |
      | pi          |
      | codex       |

  Scenario: a harness nobody registered is refused, listing what there is
    Given a registry with the coding CLIs registered
    When I build the harness "strands"
    Then building it fails saying "no harness 'strands'"

  Scenario: the old name of our own loop is not a harness: there is no compatibility alias
    Given a registry with the coding CLIs registered
    When I build the harness "internal"
    Then building it fails saying "no harness 'internal'"
