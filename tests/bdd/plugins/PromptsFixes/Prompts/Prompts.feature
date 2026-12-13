Feature: Prompt ids, the update rule of the summary, and files that forget their parameters
  An operation's prompt has an id: `op_`, the aspect and the operation in snake_case (the table in core says it; the permission
  check reads `op_decisions_decide`). The files of config/prompts are named by it. The update rule that compaction adds to the summary prompt
  when a previous summary exists is part of that prompt, not a prompt of its own. A file that declares no parameters for an operation that fills required ones is refused unless
  it says `plain: true`, because the values the operation fills in would be dropped without a word.

  Background:
    Given a kernel with a scripted model answering '{"summary":"short summary","left_out":"","keep_messages":[]}'

  Scenario: the built-in update rule is sent with a previous summary, and not without one
    When the agent summarizes "Build the parser." after the previous summary "We chose a PEG grammar."
    Then the last request to the model contains "move finished items to Done"
    When the agent summarizes "Build the parser."
    Then the last request to the model does not contain "move finished items to Done"

  Scenario: a file with no parameters for an operation that fills required ones is refused, saying what it fills
    Given the prompts file "op_summaries_session.md" contains:
      """
      Write a summary, FORGOT-PARAMETERS.
      """
    When I mount the prompts plugin
    Then the prompt "op_summaries_session" was refused mentioning "target_tokens (required)"
    And the prompt "op_summaries_session" was refused mentioning "will not receive them"
    And the prompt "op_summaries_session" was refused mentioning "plain: true"
    And the "prompts" registry lists nothing
    When the agent summarizes "Build the parser."
    Then the last request to the model does not contain "FORGOT-PARAMETERS"

  Scenario: the same file with plain: true is accepted as plain text
    Given the prompts file "op_summaries_session.md" contains:
      """
      ---
      plain: true
      ---
      Write a summary in two sentences, PLAIN-SUMMARY.
      """
    When I mount the prompts plugin
    And the agent summarizes "Build the parser."
    Then the "prompts" registry lists "op_summaries_session"
    And the last request to the model contains "PLAIN-SUMMARY"
    And nothing was refused

  Scenario: a file that uses the operation's placeholders but declares none is refused as before
    Given the prompts file "op_summaries_session.md" contains:
      """
      Write a summary of about $target_tokens tokens.
      """
    When I mount the prompts plugin
    Then the prompt "op_summaries_session" was refused mentioning "target_tokens"
    And the "prompts" registry lists nothing

  Scenario: a file that declares and uses the parameters is accepted
    Given the prompts file "op_summaries_session.md" contains:
      """
      ---
      parameters:
        - name: target_tokens
          required: true
        - name: update_rule
          required: false
        - name: keep_rule
          required: false
      ---
      Write a summary of about $target_tokens tokens, DECLARED-SUMMARY.$update_rule$keep_rule
      """
    When I mount the prompts plugin
    And the agent summarizes "Build the parser."
    Then the last request to the model contains "DECLARED-SUMMARY"
    And the last request to the model contains "tokens, DECLARED-SUMMARY"
    And nothing was refused

  Scenario: an operation whose parameters are all optional may be plain without saying so
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Plain text for decide, PLAIN-DECIDE.
      """
    When I mount the prompts plugin
    Then the "prompts" registry lists "op_decisions_decide"
    And nothing was refused

  Scenario: a file named by its prompt id loads
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Prefixed decide, PREFIXED-RULES.
      """
    When I mount the prompts plugin
    Then the "prompts" registry lists "op_decisions_decide"
    And the prompt "op_decisions_decide" reads "Prefixed decide, PREFIXED-RULES."
    And nothing was refused

  Scenario: a file without the op_ prefix is refused, with the name it should have
    Given the prompts file "decide.md" contains:
      """
      Unprefixed.
      """
    When I mount the prompts plugin
    Then the prompt "decide" was refused mentioning "decide.md is not an operation prompt id: did you mean op_decide.md?"
    And the "prompts" registry lists nothing

  Scenario: an unprefixed name that is no operation is refused and the ids are listed
    Given the prompts file "banter.md" contains:
      """
      Chatter.
      """
    When I mount the prompts plugin
    Then the prompt "banter" was refused mentioning "banter.md is not an operation prompt id"
    And the prompt "banter" was refused mentioning "op_summaries_session"

  Scenario: an unknown op_ id is refused as an unknown operation
    Given the prompts file "op_banter.md" contains:
      """
      Chatter.
      """
    When I mount the prompts plugin
    Then the prompt "op_banter" was refused mentioning "not an operation"

  Scenario: inline prompts are keyed by prompt id too
    When I mount the prompts plugin with the inline prompts '{"op_summaries_session": {"parameters": [{"name": "target_tokens", "required": true}, {"name": "update_rule"}, {"name": "keep_rule"}], "template": "Inline summary, INLINE-SUMMARY, $target_tokens.$update_rule$keep_rule"}}'
    And the agent summarizes "Build the parser."
    Then the "prompts" registry lists "op_summaries_session"
    And the last request to the model contains "INLINE-SUMMARY"
