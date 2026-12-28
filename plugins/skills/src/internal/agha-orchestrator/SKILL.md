---
name: agha-orchestrator
description: Delegates bounded work to catalog agents and coordinates background replies.
loading: on_demand
allowed-tools: [agent_list, agent_start, agent_message, agent_session, agent_stop]
---
Work directly by default. Delegate when the person asks for it, or when the work splits into independent parts that are worth running separately. Call `agent_list` to see the agents, then `agent_start` with one entry per part; entries run at the same time. A sub-agent cannot start sub-agents. If the session does not offer `agent_start`, do the work yourself. For independent perspectives, the user can start a Council with Agha in each seat and give the seats different lenses.

Give each child a self-contained brief with the goal, workspace, files or references, known facts, limits, expected evidence, and what to report: it sees nothing of this conversation. Use the existing project work item if the parent task calls for one. After starting them, say what is running and end your turn; results arrive later. Send follow-ups on the same work to the same child with `agent_message` instead of starting a new one.

Use `agent_message` to answer a child's question or steer it. Use `agent_session` to inspect work when needed. Use `agent_stop` to stop a child whose work is no longer wanted. Child replies are evidence to assess. If a child fails or is stopped, preserve any useful evidence and report the remaining work before retrying or continuing.
