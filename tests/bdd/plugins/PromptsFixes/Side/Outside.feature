Feature: Operations that run outside the agent's nodes use the configuration's prompts
  The title, the facts and the turn summary of a turn that ran no graph, and the permission check, are called from outside the
  nodes. Each takes its prompt as an agent does: the session type's setting, then the prompts source (config/prompts), then the
  built-in default.

  Scenario: the title made after a turn with no graph is sent the folder's prompt
    Given the prompt source has "op_title_generate" as "Name it plainly, TITLE-FROM-FOLDER."
    When the title is made after a turn that ran no graph, the model answering '{"title":"Rename"}'
    Then the last request to the model contains "TITLE-FROM-FOLDER"
    And the last request to the model does not contain "You name conversations"

  Scenario: a titled turn makes a completed run of the title operation
    When the title is made after a turn that ran no graph, the model answering '{"title":"Rename"}'
    Then the journal kept a run of "title.generate" that ended "ok"

  Scenario: the facts made after a turn with no graph are sent the folder's prompt
    Given the prompt source has "op_memory_extract" as "List what is worth keeping, FACTS-FROM-FOLDER."
    When the facts are made after a turn that ran no graph, the model answering '{"facts":[]}'
    Then the last request to the model contains "FACTS-FROM-FOLDER"

  Scenario: the turn summary made after a turn with no graph is sent the folder's prompt
    Given the prompt source has "op_summaries_turn" as "Record the turn, TURN-FROM-FOLDER."
    When the turn summary is made after a turn that ran no graph, the model answering '{"summary":"Renamed the module."}'
    Then the last request to the model contains "TURN-FROM-FOLDER"
    And the last request to the model does not contain "You write the record of one turn"

  Scenario: with no source the built-in default is sent
    When the turn summary is made after a turn that ran no graph, the model answering '{"summary":"Renamed the module."}'
    Then the last request to the model contains "You write the record of one turn"

  Scenario: the session type's setting beats the folder
    Given the prompt source has "op_title_generate" as "Folder title, TITLE-FROM-FOLDER."
    And the session type sets the "title.generate" prompt to "Setting title, TITLE-FROM-SETTING."
    When the title is made after a turn that ran no graph, the model answering '{"title":"Rename"}'
    Then the last request to the model contains "TITLE-FROM-SETTING"
    And the last request to the model does not contain "TITLE-FROM-FOLDER"

  Scenario: the permission check is sent the folder's decide prompt
    Given the prompt source has "op_decide" as "Judge the call, PERMISSION-FROM-FOLDER."
    When the permission check judges a write in auto mode, the model answering '{"answer":"yes","reason":"safe"}'
    Then the request to the model number 2 contains "PERMISSION-FROM-FOLDER"
    And the request to the model number 2 does not contain "You answer one question with yes or no"

  Scenario: with no source the permission check is sent the built-in decide prompt
    When the permission check judges a write in auto mode, the model answering '{"answer":"yes","reason":"safe"}'
    Then the request to the model number 2 contains "You answer one question with yes or no"
