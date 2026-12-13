Feature: The compaction run says whether the summary stayed over its budget
  The result of the `summaries.session` run, carried by its `operation.completed` event, holds the summary's size, the target it
  was given and whether it stayed over after the one request to tighten it.

  Scenario: a summary that stays over its budget is announced as such
    Given the person says "u1": "Please write the tokenizer."
    And the assistant answers "a1": "Done."
    And the person says "u2": "Now the parser."
    And the summarising model writes a summary of 1500 words
    When the compaction runs
    Then the compaction run says the summary is over its budget
    And the compaction run reports the summary's size and the target it was given

  Scenario: a summary within its budget is not
    Given the person says "u1": "Please write the tokenizer."
    And the assistant answers "a1": "Done."
    And the person says "u2": "Now the parser."
    And the summarising model keeps the messages ""
    When the compaction runs
    Then the compaction run says the summary is within its budget
