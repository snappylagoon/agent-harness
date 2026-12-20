# Per-request system reminder

Status: Built. Offline verification with fixed-clock fixtures and scripted harness context tests.

The YAML reminder replaces the JSON child roster. Fixtures check the session ID,
UTC timestamp, task folder, repository checkout path, live branch and running
child states. Repeating an identical snapshot still attaches it to the next user
message. A resumed ACP prompt carries an empty list after the last child leaves.

The implementation run reported 57 passing tests across Notes, EnvironmentNote,
GitNote and CliHarnessContext. These checks cover rendering and prompt assembly
without model calls.
