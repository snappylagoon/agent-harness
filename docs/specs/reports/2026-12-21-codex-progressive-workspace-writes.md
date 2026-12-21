Status: Recorded against the desktop incident and verified with a scratch MCP invocation on Windows.

# Progressive Codex workspace writes

The affected project chat was bound to the Assistant with the Agha bootstrap skill, write tool access, and Full access permissions. The session record contains three completed Codex turns and zero approval requests. All Bash calls shown in the record read or searched files. The only failed call tried to load Bash from the on-demand catalogue, although Bash was already offered. The agent opened the core self-edit workflow for a desktop UI change and repeatedly reported that the session was read-only before requesting a write.

A scratch check built the same combination with the Codex permission selector, the progressive CLI host, and the real Bash runtime. The check used a local MCP connection and a temporary directory, with no model or live session required.

| Case | Expected | Observed |
| --- | --- | --- |
| Progressive Full access | Codex native sandbox remains read-only | Read-only with native approval policy set to never |
| Host Bash offered directly | An approved-in-scope invocation can write | Bash wrote the expected content through MCP |
| Host Bash explicitly denied | It is withheld and the write cannot occur | Bash was absent from the offered set, and the file was absent |

The failure is at the routing and tool guidance boundary. A desktop UI edit should load the UI skill. Workspace file operations should use an offered Agent Harness tool and its own policy decision. The Codex native sandbox remains constrained, and the core self-edit workflow still applies when the session has candidate tools. The scratch check proves the tool route and denial behavior. It does not measure live model compliance with revised skill wording.

## Antigravity and native Agha

- The signed-in Antigravity CLI completed a progressive Full access turn with explicit guidance to use hosted Bash. Bash wrote the expected content in a temporary workspace. The scripted ACP check also verifies that an offered Bash write receives permission and a withheld Bash write does not.
- The native Agha loop completed a progressive Full access turn with a scripted model and the real Bash runtime. The check read the expected file contents back from the temporary workspace.
- The `G67` golden checks passed 160 tests, and `G00-docs` passed.
