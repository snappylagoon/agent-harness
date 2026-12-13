Feature: Messages kept word for word are carried from one compaction to the next
  A compaction copies the user messages the model named, word for word, after its summary, and records them (id and text) on the
  summary's record. The next compaction offers those messages to the model again, by id, beside the new span's user messages, so
  it can keep or drop each; the previous summary it is given no longer repeats them. What is kept is re-copied word for word and
  the budget covers the total, so it never grows without bound.

  Scenario: three compactions keep an old constraint word for word and drop an irrelevant old message
    Given the person says "u1": "Never use semicolons in any code you write."
    And the assistant answers "a1": "Understood."
    And the person says "u2": "The weather is lovely today, is it not?"
    And the assistant answers "a2": "It is."
    And the person says "u3": "Please write the tokenizer."
    And the summarising model keeps the messages "u1"
    And the summarising model keeps the messages "u1"
    And the summarising model keeps the messages "u1"
    When the compaction runs
    Then the last summary keeps the messages "u1, u2"
    And the last summary message keeps "u1" word for word
    And the last summary message keeps "u2" word for word
    Given the assistant answers "a3": "Here is the tokenizer."
    And the person says "u4": "Now the parser."
    When the compaction runs
    Then the last request to the model offers "u1" once
    And the last request to the model offers "u2" once
    And the last request to the model does not contain "<said id="
    And the last summary keeps the messages "u1, u3"
    And the last summary message keeps "u1" word for word
    And the last summary message does not keep "u2"
    Given the assistant answers "a4": "Here is the parser."
    And the person says "u5": "Now the evaluator."
    When the compaction runs
    Then the last request to the model offers "u1" once
    And the last request to the model offers "u3" once
    And the last summary keeps the messages "u1, u4"
    And the last summary message keeps "u1" word for word
    And the last summary message does not keep "u2"
    And the last summary message does not keep "u3"
    And the record of the last summary holds the text of "u1" word for word
    And the kept messages of the last summary take at most 300 tokens together

  Scenario: the budget covers the total kept, so a carried message that no longer fits is skipped and said so
    Given the person says "u1" in 100 words
    And the assistant answers "a1": "Understood."
    And the person says "u2" in 100 words
    And the assistant answers "a2": "Done."
    And the person says "u3" in 100 words
    And the summarising model keeps the messages "u1"
    And the summarising model keeps the messages "u1, u2"
    When the compaction runs
    Then the last summary keeps the messages "u1, u2"
    Given the assistant answers "a3": "Done again."
    And the person says "u4": "Go on."
    When the compaction runs
    Then the last summary keeps the messages "u1, u3"
    And the last summary skipped the messages "u2"
    And the kept messages of the last summary take at most 300 tokens together

  Scenario: a compaction replayed from the same conversation writes the same summary and record
    Given the person says "u1": "Never use semicolons in any code you write."
    And the assistant answers "a1": "Understood."
    And the person says "u2": "Write the tokenizer."
    And the summarising model keeps the messages "u1"
    And the summarising model keeps the messages "u1"
    When the compaction runs
    And the assistant answers "a2": "Here it is."
    And the person says "u3": "Now the parser."
    And the compaction runs
    Then the last compaction run again from the same conversation writes the same summary and record

  Scenario: a record written before carry-over still reads, and carries nothing
    Then a summary record written before carry-over reads with no kept texts
