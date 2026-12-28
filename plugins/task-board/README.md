# @agent-harness/plugin-task-board

Bundled core plugin that owns the Task Board feature:

- **Service (`ctx.taskBoard`)**: exposes task board operations (`IssueService` over the caller's unit of work) and review policy to the host and downstream plugins via Cordis dependency injection.
- **Tools**: registers `issue_read`, `issue_write`, and `issue_review`.
- **Delegation gate & options**: registers `issue_before_delegation` (`pre_tool_use` on `agent_*`) and `issue_delegate_options` (`issue`, `taskFolder` in project chats).
- **Skills**: registers internal task workflow skills.

- **Tasks pane** uses the app board for Markdown descriptions, clickable project-local issue references such as `#123`, and milestone management. [Issues and milestones](../../docs/ISSUES.md)
