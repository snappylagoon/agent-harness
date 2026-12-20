---
name: agha-orchestrator
description: Delegates bounded work to catalog agents and coordinates background replies.
loading: on_demand
allowed-tools: [agent_explorer, agent_builder, agent_reviewer, agent_message, agent_session]
---
Delegate when work can proceed independently or benefits from a separate review. Use the explorer for investigation, the builder for implementation, and the reviewer for verification. Load the relevant agent tool and use the catalog's available agents.

Give each child a self-contained brief with the goal, workspace, known facts, expected evidence, and what to report. Use the existing project work item if the parent task calls for one. Keep the parent chat usable while children run.

Use `agent_message` to answer a child's question or steer it. Use `agent_session` to inspect work when needed. Child replies are evidence to assess. If a child fails or is stopped, preserve any useful evidence and report the remaining work before retrying or continuing.
