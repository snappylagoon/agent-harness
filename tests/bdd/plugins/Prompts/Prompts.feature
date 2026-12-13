Feature: Prompts in the configuration
  config/prompts/<prompt id>.md (`op_` and the operation, `op_decisions_decide.md`) replaces the built-in prompt of an operation. The prompts plugin reads the folder into the
  `prompts` registry and follows edits live; the agent host asks the registry at each operation call. Precedence: a session
  type's setting, then the folder (over the plugin row's inline prompts), then the built-in default. A file that is wrong is
  refused and the previous prompt stays.

  Background:
    Given a kernel with a scripted model answering '{"answer":"yes","reason":"because"}'

  Scenario: with no prompts plugin the built-in default is sent
    When the agent decides "Is it raining?"
    Then the last request to the model contains "You answer one question with yes or no"
    And the "prompts" registry lists nothing

  Scenario: a folder prompt replaces the built-in and an operation call is sent it
    Given the prompts file "op_decisions_decide.md" contains:
      """
      ---
      description: "pirate decide"
      parameters:
        - name: guidance
          required: false
      ---
      Answer yes or no like a pirate, PIRATE-RULES.$guidance
      """
    When I mount the prompts plugin
    And the agent decides "Is it raining?"
    Then the "prompts" registry lists "op_decisions_decide"
    And the prompt "op_decisions_decide" reads "Answer yes or no like a pirate, PIRATE-RULES.$guidance"
    And the last request to the model contains "PIRATE-RULES"
    And the last request to the model does not contain "You answer one question with yes or no"
    And the last request to the model still holds the preamble
    And nothing was refused

  Scenario: a prompt that declares no parameters is plain text
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Plain text for decide, PLAIN-RULES.
      """
    When I mount the prompts plugin
    And the agent decides "Is it raining?"
    Then the last request to the model contains "PLAIN-RULES"
    And nothing was refused

  Scenario: a session type's setting beats the folder
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Folder text, FOLDER-RULES.
      """
    And the session type sets the "decisions.decide" prompt to "Setting text, SETTING-RULES."
    When I mount the prompts plugin
    And the agent decides "Is it raining?"
    Then the last request to the model contains "SETTING-RULES"
    And the last request to the model does not contain "FOLDER-RULES"

  Scenario: a removed file falls back to the built-in default
    Given the kernel watches
    And the prompts file "op_decisions_decide.md" contains:
      """
      Folder text, FOLDER-RULES.
      """
    When I mount the prompts plugin
    And the agent decides "Is it raining?"
    Then the last request to the model contains "FOLDER-RULES"
    When the prompts file "op_decisions_decide.md" is removed
    Then the prompt "op_decisions_decide" is gone within a moment
    When the agent decides "Is it raining again?"
    Then the last request to the model contains "You answer one question with yes or no"

  Scenario: an edit while running is followed by the next call
    Given the kernel watches
    And the prompts file "op_decisions_decide.md" contains:
      """
      First text, FIRST-RULES.
      """
    When I mount the prompts plugin
    And the agent decides "Is it raining?"
    Then the last request to the model contains "FIRST-RULES"
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Second text, SECOND-RULES.
      """
    Then the prompt "op_decisions_decide" reads "Second text, SECOND-RULES." within a moment
    When the agent decides "Is it raining again?"
    Then the last request to the model contains "SECOND-RULES"
    And the last request to the model does not contain "FIRST-RULES"

  Scenario: a file added while running is picked up
    Given the kernel watches
    When I mount the prompts plugin
    Then the "prompts" registry lists nothing
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Added text, ADDED-RULES.
      """
    Then the prompt "op_decisions_decide" reads "Added text, ADDED-RULES." within a moment

  Scenario: a file that does not parse is refused and the previous prompt stays
    Given the kernel watches
    And the prompts file "op_decisions_decide.md" contains:
      """
      Good text, GOOD-RULES.
      """
    When I mount the prompts plugin
    Given the prompts file "op_decisions_decide.md" contains:
      """
      ---
      parameters: [
      ---
      Broken text.
      """
    Then the prompt "op_decisions_decide" was refused mentioning "front matter"
    And the prompt "op_decisions_decide" reads "Good text, GOOD-RULES."
    When the agent decides "Is it raining?"
    Then the last request to the model contains "GOOD-RULES"

  Scenario: a template with a placeholder it does not declare is refused
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Text with $nope.
      """
    When I mount the prompts plugin
    Then the prompt "op_decisions_decide" was refused mentioning "nope"
    And the "prompts" registry lists nothing
    When the agent decides "Is it raining?"
    Then the last request to the model contains "You answer one question with yes or no"

  Scenario: a file for an unknown operation is refused
    Given the prompts file "op_banter.md" contains:
      """
      Chatter.
      """
    When I mount the prompts plugin
    Then the prompt "op_banter" was refused mentioning "not an operation"
    And the "prompts" registry lists nothing

  Scenario: a file with other parameters than the operation fills is refused and the previous prompt stays
    Given the kernel watches
    And the prompts file "op_decisions_decide.md" contains:
      """
      Good text, GOOD-RULES.
      """
    When I mount the prompts plugin
    Given the prompts file "op_decisions_decide.md" contains:
      """
      ---
      parameters:
        - name: labels
      ---
      Wrong parameters $labels.
      """
    Then the prompt "op_decisions_decide" was refused mentioning "declares parameters [labels]"
    And the prompt "op_decisions_decide" reads "Good text, GOOD-RULES."

  Scenario: README.md and subfolders are not read
    Given the prompts file "README.md" contains:
      """
      # Notes about prompts
      """
    And the prompts file "examples/op_decisions_decide.md" contains:
      """
      Example text.
      """
    When I mount the prompts plugin
    Then the "prompts" registry lists nothing
    And nothing was refused

  Scenario: an inline prompt works and the folder wins a clash
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Folder text, FOLDER-RULES.
      """
    When I mount the prompts plugin with the inline prompts '{"op_decisions_decide": "Inline decide, INLINE-RULES.", "op_decisions_classify": {"description": "inline classify", "parameters": [{"name": "labels"}, {"name": "fallback_rule", "required": false}, {"name": "guidance", "required": false}], "template": "Pick one of $labels, INLINE-CLASSIFY.$fallback_rule$guidance"}}'
    Then the "prompts" registry lists "op_decisions_classify, op_decisions_decide"
    And the prompt "op_decisions_decide" reads "Folder text, FOLDER-RULES."
    And the prompt "op_decisions_classify" reads "Pick one of $labels, INLINE-CLASSIFY.$fallback_rule$guidance"
    When the prompts file "op_decisions_decide.md" is removed
    And I unmount the prompts plugin
    And I mount the prompts plugin with the inline prompts '{"op_decisions_decide": "Inline decide, INLINE-RULES."}'
    And the agent decides "Is it raining?"
    Then the last request to the model contains "INLINE-RULES"

  Scenario: an inline prompt with the wrong parameters is refused
    When I mount the prompts plugin with the inline prompts '{"op_decisions_classify": {"parameters": [{"name": "guidance"}], "template": "Wrong $guidance."}}'
    Then the prompt "op_decisions_classify" was refused mentioning "declares parameters [guidance]"
    And the "prompts" registry lists nothing

  Scenario: the plugin unmounts cleanly
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Folder text, FOLDER-RULES.
      """
    When I mount the prompts plugin
    Then the "prompts" registry lists "op_decisions_decide"
    When I unmount the prompts plugin
    Then the "prompts" registry lists nothing
    And the kernel sweeps cleanly
    When the agent decides "Is it raining?"
    Then the last request to the model contains "You answer one question with yes or no"

  Scenario: the registry shows provenance in the kernel snapshot
    Given the prompts file "op_decisions_decide.md" contains:
      """
      Folder text, FOLDER-RULES.
      """
    When I mount the prompts plugin
    Then the kernel snapshot shows the "op_decisions_decide" prompt in the registry "prompts" provided by the row "prompts"
    And provenance of the prompt "op_decisions_decide" names the row "prompts"

  Scenario: the shipped examples equal the built-in prompts and each is accepted as an override
    Then the shipped examples equal the built-in prompts
    And every shipped example is accepted as the prompt of its operation
