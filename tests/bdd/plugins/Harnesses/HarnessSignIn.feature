Feature: Sign in to a subscription harness from a terminal
  A harness whose CLI is installed but signed out has a Sign in action. It opens a terminal that runs the login command. When the
  terminal ends, the host probes the harness again, and the bus carries one harness.availability_changed event if the state changed.
  The CLI here is a stub: it is signed out until its login command has run.

  Scenario: a signed out harness is signed in from its terminal and becomes ready
    Given a host with terminals and a stub codex that is signed out
    Then the host reports the harness "codex" as "signed_out"
    When I sign in to the harness "codex"
    Then the sign in terminal typed "codex login; exit"
    When the stub login runs and its terminal ends
    Then the host reports the harness "codex" as "ready"
    And the bus holds one availability event of "codex" from "signed_out" to "ready"
