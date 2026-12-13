Feature: A compacted session stays correct across reboots, branches, failures and harnesses
  The summary is a message of the transcript and a record of the turn that made it, so it is kept with the session and replayed as
  it was. These scenarios probe what could go wrong around it: another process after a reboot, a regenerated or edited turn, a
  branch from a message, a summary call that fails, a conversation whose kept turns are over the limit by themselves, and a session that leaves
  our loop for a coding CLI (which compacts for itself). Offline: the model is scripted, and the scripted reply to the summarising
  call is the summary.

  Scenario: the summary survives a reboot of the kernel: the next turn, in another process, is sent the summary and not what it covers
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '{"summary": "the earlier talk", "left_out": ""}'
      - { text: "A2", usage: { input: 60, output: 20 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And the kernel is rebooted with the provider "fake" now replying:
      """
      - { text: "A3", usage: { input: 70, output: 20 } }
      """
    And I continue the same session on the storage seam
    And I send "Q3" in the session
    Then the session holds 3 turns on its timeline
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 summary steps
    And the trace's turn 3 model request 1 was sent 4 messages
    And the trace's turns were noted by 2 different boots of the kernel

  Scenario: a branch keeps the summary of the turns it shares, and never one that only another branch made
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '{"summary": "the earlier talk", "left_out": ""}'
      - { text: "A2", usage: { input: 60, output: 20 } }
      - { text: "A3", usage: { input: 70, output: 20 } }
      - { text: "A3 again", usage: { input: 70, output: 20 } }
      - { text: "A1 edited", usage: { input: 10, output: 5 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I send "Q3" in the session
    And I regenerate turn 3 of the session
    And I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 summary steps
    And the trace's turn 3 model request 1 was sent 4 messages
    When I edit turn 1 of the session to "Q1 edited"
    And I explain the session from its stored data
    Then the trace has no problems
    And the trace has 0 summary steps
    And the trace's turn 1 model request 1 was sent 1 messages

  Scenario: a session branched from a message carries the summary with its transcript, so it is sent the summary too
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '{"summary": "the earlier talk", "left_out": ""}'
      - { text: "A2", usage: { input: 60, output: 20 } }
      - { text: "A3", usage: { input: 70, output: 20 } }
      - { text: "A4", usage: { input: 70, output: 20 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I send "Q3" in the session
    And I branch the session from the answer of turn 3 and go on in the new session
    And I send "Q4" in the session
    And I explain the session from its stored data
    Then the trace's turn 4 model request 1 was sent 6 messages

  Scenario: a summary that fails is recorded, the turn answers all the same, and it is not tried again in the turn
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - "this is not a summary"
      - "nor is this, the one correction the call is given"
      - { tools: [{ name: current_time, input: { timezone: UTC } }], usage: { input: 800, output: 50 } }
      - { text: "A2", usage: { input: 800, output: 50 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    Then turn 2 of the session ended as "final_answer"
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 summary steps
    And summary step 1 of the trace failed
    And the trace's turn 2 made 2 model requests

  Scenario: what is kept is over the limit by itself: the summary is made once, not again at every model call
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '{"summary": "the earlier talk", "left_out": ""}'
      - { tools: [{ name: current_time, input: { timezone: UTC } }], usage: { input: 900, output: 50 } }
      - { tools: [{ name: current_time, input: { timezone: UTC } }], usage: { input: 900, output: 50 } }
      - { text: "A2", usage: { input: 900, output: 50 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 summary steps
    And the trace's turn 2 made 3 model requests

  Scenario: an agent told not to compact is sent everything, however long
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - { text: "A2", usage: { input: 900, output: 50 } }
      - { text: "A3", usage: { input: 900, output: 50 } }
      """
    And a kernel booted from the standard plugins
    And the agent does not compact
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I send "Q3" in the session
    And I explain the session from its stored data
    Then the trace has 0 summary steps
    And the trace's turn 3 model request 1 was sent 5 messages

  Scenario: a session that moves from our loop to a coding CLI tells the CLI the earlier conversation once, as the summary
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1 about pears", usage: { input: 800, output: 50 } }
      - '{"summary": "the earlier talk was about apples", "left_out": ""}'
      - { text: "A2", usage: { input: 60, output: 20 } }
      """
    And the extra plugin "claude" from "$REPO/packages/plugin-harnesses/src/ClaudeCode.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCliPrompt.ts", "claude says hello", "$WORK/cli-prompt.txt"]}'
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1 about pears" in the session
    And I send "Q2 about plums" in the session
    And the agent is on the harness "claude_code" with the model "fake:scripted"
    And I send "Q3 about figs" in the session
    Then turn 3 of the session ended as "final_answer"
    And the prompt the CLI was given contains "apples"
    And the prompt the CLI was given contains "User: Q2 about plums"
    And the prompt the CLI was given contains "Q3 about figs"
    And the prompt the CLI was given contains "Q1 about pears"
    And the prompt the CLI was given does not contain "A1 about pears"
