---
name: agha-orchestrator
description: Delegates bounded work to catalog agents and coordinates background replies.
loading: on_demand
allowed-tools: [agent_message, agent_session]
---
Check the available agent tools before delegating. Delegate independent work only through a tool offered by the session. A default Agha session works directly: load the relevant skills and carry out the investigation, implementation, or review yourself. For independent perspectives, the user can start a Council with Agha in each seat and give the seats different lenses.

Give each child a self-contained brief with the goal, workspace, known facts, expected evidence, and what to report. Use the existing project work item if the parent task calls for one. Keep the parent chat usable while children run.

Use `agent_message` to answer a child's question or steer it. Use `agent_session` to inspect work when needed. Child replies are evidence to assess. If a child fails or is stopped, preserve any useful evidence and report the remaining work before retrying or continuing.
