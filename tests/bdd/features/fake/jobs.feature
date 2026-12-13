Feature: Background jobs, on our own loop with a scripted model
  A tool that runs in the background returns a handle at once, so a turn is not blocked by it. The job's result is said to the
  conversation when it ends: into the turn if it still runs, else to the app, which can continue the conversation

  Background:
    Given an agent on the "own" harness using the "scripted" provider
    And the "run_tests" tool is available
    And the "slow_lookup" tool is available

  Scenario: a background tool returns a handle and the turn ends without waiting
    Given a scripted model that:
      | call   | run_tests              | {} |
      | answer | The tests are running. |    |
    When I ask "Run the tests"
    Then the turn completes
    And the model was handed a job handle for "run_tests"
    And the job is still running
    And the events include "job.started"
    And the events are numbered one after another

  Scenario: a result that arrives while the turn runs is said to the model before its next call
    Given the job will finish with "212 passed" while the turn is still running
    And a scripted model that:
      | call   | run_tests   | {} |
      | call   | slow_lookup | {} |
      | answer | All passed. |    |
    When I ask "Run the tests and look something up"
    Then the turn completes
    And the model was told "212 passed" before its last call
    And the events include "job.settled"
    And the events are numbered one after another

  Scenario: a result after the turn ended is available to the app, which continues the conversation
    Given a scripted model that:
      | call   | run_tests      | {} |
      | answer | It is running. |    |
      | answer | All green.     |    |
    When I ask "Run the tests"
    Then the turn completes
    When the job finishes with "all green"
    Then the app was told the job succeeded with "all green"
    When the app continues the conversation with the job's result
    Then the model was told the job's result when the conversation continued
    And the answer mentions "green"

  Scenario: cancelling the turn leaves the job running
    Given a scripted model that:
      | call   | run_tests   | {} |
      | call   | slow_lookup | {} |
      | answer | never said  |    |
    When I ask "Run the tests and look something up" and the person stops the turn while it runs
    Then the turn ends as "canceled"
    And the job is still running

  Scenario: cancelling the job reports it canceled
    Given a scripted model that:
      | call   | run_tests      | {} |
      | answer | It is running. |    |
    When I ask "Run the tests"
    And I cancel the job
    Then the job was canceled
    And the app was told the job canceled with "no longer needed"

  Scenario: a background write is still approved first
    Given the "deploy" tool is available
    And a person who will approve every action
    And a scripted model that:
      | call   | deploy             | {"target": "staging"} |
      | answer | Deploying staging. |                       |
    When I ask "Deploy to staging"
    Then the turn completes
    And the person was asked about "deploy"
    And the deploy ran for "staging"

  Scenario: a refused background write never starts
    Given the "deploy" tool is available
    And a person who will refuse every action
    And a scripted model that:
      | call   | deploy          | {"target": "prod"} |
      | answer | Deploying prod. |                    |
    When I ask "Deploy to prod"
    Then the turn ends as "canceled"
    And the person was asked about "deploy"
    And nothing was deployed
