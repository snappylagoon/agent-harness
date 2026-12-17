Feature: agha acp, an editor drives agha over standard input and output
  The real command and host run over a fake server. An ACP client plays the editor. Standard output carries ACP frames only

  Scenario: a prompt streams the text and ends with end_turn
    Given an editor connected to agha acp over a fake server whose turn:
      | text  | hello     |
      | ended | completed |
    When the editor starts a session and sends the prompt "hi"
    Then the editor has seen the text "hello"
    And the prompt ends with the stop reason "end_turn"

  Scenario Outline: a tool approval goes to the editor and the answer reaches the server (<option>)
    Given an editor connected to agha acp over a fake server whose turn:
      | asks to run | shell       |
      | waits for   | the answer  |
      | ended       | completed   |
    And the editor answers a permission request with "<option>"
    When the editor starts a session and sends the prompt "run it"
    Then the prompt ends with the stop reason "end_turn"
    And the server was told to answer the ask as approved "<approved>"

    Examples:
      | option      | approved |
      | allow_once  | true     |
      | reject_once | false    |

  Scenario: a cancel ends the prompt as cancelled
    Given an editor connected to agha acp over a fake server whose turn:
      | text      | working  |
      | waits for | the cancel |
      | ended     | canceled |
    When the editor starts a session and sends the prompt "long task"
    And the editor cancels the session
    Then the prompt ends with the stop reason "cancelled"

  Scenario: a second prompt while one is open is refused
    Given an editor connected to agha acp over a fake server whose turn:
      | text       | working |
      | stays open |         |
    When the editor starts a session and sends the prompt "first"
    And the editor has seen the text "working"
    And the editor sends a second prompt for the session
    Then the second prompt is refused as already open

  Scenario: closing standard input ends the process with exit 0
    Given an editor connected to agha acp over a fake server whose turn:
      | text       | working |
      | stays open |         |
    When the editor starts a session and sends the prompt "first"
    And the editor closes standard input
    Then the process exits with code 0

  Scenario: a stored session is loaded and its transcript replayed
    Given an editor connected to agha acp over a fake server whose turn:
      | ended | completed |
    When the editor loads a stored session
    Then the editor has seen the stored transcript replayed

  Scenario: the editor sets the permission mode
    Given an editor connected to agha acp over a fake server whose turn:
      | ended | completed |
    When the editor opens a session
    And the editor sets the mode "bypass_permissions"
    Then the server stored the permission mode "bypass_permissions"

  Scenario: a new session lists the agha commands to the editor
    Given an editor connected to agha acp over a fake server whose turn:
      | ended | completed |
    When the editor opens a session
    Then the editor has seen the commands "cmd:review"

  Scenario: the editor's MCP server is attached to the session and detached when standard input closes
    Given an editor connected to agha acp over a fake server whose turn:
      | ended | completed |
    When the editor starts a session with the MCP server "files"
    Then the server was told to attach the MCP server "files"
    And closing standard input detached the MCP servers of the session

  Scenario: agha acp refuses to start above depth 2
    When agha acp is started with AGENT_HARNESS_ACP_DEPTH set to 3
    Then agha acp exits with code 1 and writes nothing to standard output
