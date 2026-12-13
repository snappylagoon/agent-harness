Feature: Tool, skill, storage and clock plugins
  Existing code wrapped as plugins. Tool plugins register what a tool runtime serves into the tools registry, the skills plugin
  loads SKILL.md folders into the skills registry, storage and clock are single-provider seams whose dependents re-apply
  when the provider is swapped. {dir} in options is the scenario's temp folder.

  Scenario: the built-in tools mount, are listed and can be called through the registry
    Given a kernel
    And the file "notes/a.txt" in the temp folder contains:
      """
      hello from a file
      """
    When I mount "tools-builtin" as "builtin" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    Then the "tools" registry lists "current_time, http_get, list_files, read_file, write_file"
    And the tool "read_file" is described as "text file"
    When I call the tool "read_file" with '{"path": "notes/a.txt"}'
    Then the call answers containing "hello from a file"
    When I call the tool "list_files" with '{"path": "notes"}'
    Then the call answers containing "a.txt"

  Scenario: by default the only built-in tool is bash, and the file tools, http_get and current_time only when listed
    Given a kernel
    When I mount "tools-builtin" as "builtin" with options '{"root": "{dir}"}'
    Then the "tools" registry lists "bash"
    When I mount "tools-builtin" as "files" with options '{"root": "{dir}", "prefix": "f_", "tools": ["edit_file", "glob", "grep", "http_get", "list_files", "move_file", "read_file", "write_file"]}'
    Then the "tools" registry lists "bash, f_edit_file, f_glob, f_grep, f_http_get, f_list_files, f_move_file, f_read_file, f_write_file"

  Scenario: a tool that fails reports the runtime's own error, and a path outside the root is refused
    Given a kernel
    When I mount "tools-builtin" as "builtin" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    And I call the tool "read_file" with '{"path": "../outside.txt"}'
    Then the call fails mentioning "outside_root"
    When I call the tool "read_file" with '{"path": 5}'
    Then the call fails mentioning "invalid_input"

  Scenario: unmounting a tool plugin removes its tools
    Given a kernel
    When I mount "tools-builtin" as "builtin" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    And I mount "tools-shout" as "shout"
    Then the "tools" registry lists "current_time, http_get, list_files, read_file, shout, write_file"
    When I call the tool "shout" with '{"text": "quiet"}'
    Then the call answers containing "QUIET"
    When I unmount "builtin"
    Then the "tools" registry lists "shout"
    And calling the tool "read_file" is refused mentioning "not registered"
    When I unmount "shout"
    Then the "tools" registry lists nothing

  Scenario: a prefix keeps two mounts of one tool plugin apart
    Given a kernel
    When I mount "tools-builtin" as "one" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"], "prefix": "a_"}'
    And I mount "tools-builtin" as "two" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"], "prefix": "b_"}'
    Then the "tools" registry lists "a_current_time, a_http_get, a_list_files, a_read_file, a_write_file, b_current_time, b_http_get, b_list_files, b_read_file, b_write_file"

  Scenario: the same tools mounted twice without a prefix fail the second plugin and keep the first
    Given a kernel
    When I mount "tools-builtin" as "one" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    And I mount "tools-builtin" as "two" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    Then the plugin "one" is "active"
    And the plugin "two" is "failed" with an error mentioning "duplicate id"
    And the "tools" registry lists "current_time, http_get, list_files, read_file, write_file"

  Scenario: current_time follows the clock seam
    Given a kernel
    When I mount "clock-manual" as "clock" with options '{"start": "2031-05-06T07:08:09Z"}'
    And I mount "tools-builtin" as "builtin" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    And I call the tool "current_time" with '{"timezone": "UTC"}'
    Then the call answers containing "2031-05-06T07:08:09"

  Scenario: skills load from a folder and a SKILL.md edit shows after the plugin is mounted again
    Given a kernel
    And the file "skills/greeter/SKILL.md" in the temp folder contains:
      """
      ---
      name: greeter
      description: Greets people
      ---
      Say hello.
      """
    And the file "skills/planner/SKILL.md" in the temp folder contains:
      """
      ---
      description: Plans work
      ---
      Make a plan.
      """
    When I mount "skills-directory" as "skills" with options '{"directory": "{dir}/skills"}'
    Then the "skills" registry lists "greeter, planner"
    And the skill "greeter" renders as "Say hello."
    And the skill "greeter" is described as "Greets people"
    And the skill "planner" renders as "Make a plan."
    And the skill "greeter" comes from the temp folder
    Given the file "skills/greeter/SKILL.md" in the temp folder contains:
      """
      ---
      name: greeter
      description: Greets people warmly
      ---
      Say hello, warmly.
      """
    When I remount "skills"
    Then the skill "greeter" renders as "Say hello, warmly."
    And the skill "greeter" is described as "Greets people warmly"

  Scenario: a second directory is another mount, and unmounting one removes only its skills
    Given a kernel
    And the file "one/alpha/SKILL.md" in the temp folder contains:
      """
      ---
      description: First
      ---
      Alpha body.
      """
    And the file "two/beta/SKILL.md" in the temp folder contains:
      """
      ---
      description: Second
      ---
      Beta body.
      """
    When I mount "skills-directory" as "first" with options '{"directory": "{dir}/one"}'
    And I mount "skills-directory" as "second" with options '{"directories": ["{dir}/two"], "prefix": "extra/"}'
    Then the "skills" registry lists "alpha, extra/beta"
    When I unmount "first"
    Then the "skills" registry lists "extra/beta"
    And the skill "extra/beta" renders as "Beta body."

  Scenario: a skill with declared inputs renders with them
    Given a kernel
    And the file "skills/hi/SKILL.md" in the temp folder contains:
      """
      ---
      description: Greets
      parameters:
        - name: who
          description: whom to greet
      ---
      Hello $who.
      """
    When I mount "skills-directory" as "skills" with options '{"directory": "{dir}/skills"}'
    Then the "skills" registry lists "hi"
    And the skill "hi" rendered with '{"who": "Ada"}' is "Hello Ada."

  Scenario: a missing skills directory fails that plugin only
    Given a kernel
    When I mount "skills-directory" as "skills" with options '{"directory": "{dir}/nowhere"}'
    And I mount "tools-builtin" as "builtin" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    Then the plugin "skills" is "failed" with an error mentioning "does not exist"
    And the plugin "builtin" is "active"

  Scenario: swapping the storage provider re-applies its dependents on the new database
    Given a kernel
    When I mount "storage" as "storage" with options '{"url": "libsql:{dir}/a.db"}'
    And I mount "storage-reader" as "reader"
    Then the log is:
      """
      storage reads mikro-libsql instance 1
      """
    And the database file "a.db" exists
    When I remount "storage" with options '{"url": "libsql:{dir}/b.db"}'
    Then the log is:
      """
      storage reads mikro-libsql instance 1
      storage reads mikro-libsql instance 2
      """
    And the database file "b.db" exists
    And the plugin "reader" is "active"
    And the storage seam reports "mikro-libsql"

  Scenario: storage that cannot open fails its plugin and leaves dependents waiting
    Given a kernel
    When I mount "storage" as "storage" with options '{"url": "nonsense://x"}'
    And I mount "storage-reader" as "reader"
    Then the plugin "storage" is "failed" with an error mentioning "no database"
    And the plugin "reader" is "pending"

  Scenario: swapping the clock changes the time a dependent sees
    Given a kernel
    When I mount "clock-manual" as "clock" with options '{"start": "2020-01-01T00:00:00Z"}'
    And I mount "clock-reader" as "reader"
    Then the clock reads "2020-01-01T00:00:00.000Z"
    When the clock is advanced by 90 seconds
    Then the clock reads "2020-01-01T00:01:30.000Z"
    When I remount "clock" with options '{"start": "2040-02-03T04:05:06Z"}'
    Then the log is:
      """
      clock reads 2020-01-01T00:00:00.000Z
      clock reads 2040-02-03T04:05:06.000Z
      """

  Scenario: the manual clock sleeps by advancing, the system clock is the real time
    Given a kernel
    When I mount "clock-manual" as "clock"
    And the clock sleeps 30 seconds
    Then the clock reads "2000-01-01T00:00:30.000Z"
    When I unmount "clock"
    And I mount "clock-system" as "clock"
    And I mount "clock-reader" as "reader"
    Then the plugin "reader" is "active"

  Scenario: a failing plugin is isolated from the tool, skill and seam plugins
    Given a kernel
    When I mount "bad" as "broken"
    And I mount "clock-manual" as "clock"
    And I mount "tools-builtin" as "builtin" with options '{"root": "{dir}", "tools": ["current_time", "http_get", "list_files", "read_file", "write_file"]}'
    Then the plugin "broken" is "failed" with an error mentioning "boom"
    And the plugin "clock" is "active"
    And the plugin "builtin" is "active"
    And the "tools" registry lists "current_time, http_get, list_files, read_file, write_file"
