# One system reminder

Status: Built, merged into `dev` before a benchmark. The evidence gate fails for the five rows under "Open" until a report exists.

## Rule

One turn note, `system_reminder`, holds every session fact as top-level YAML keys.

| Key state | Sent |
|---|---|
| `time`, `running_subagents`, `meter` | every message |
| any other key, never told | yes, unless it is an empty folder list |
| told with the same value | no |
| value changed | yes, the whole key |
| told in a message that was since compacted | yes, again |

A repo of the project and of git is one entry of `repos`, matched by path.

## Open

- A benchmark report, then the evidence gate rows `note_project`, `note_folders`, `note_git_render`, `note_environment` and `note_user`.
- A key that disappears (a removed section, or a source that timed out) is not retracted.
