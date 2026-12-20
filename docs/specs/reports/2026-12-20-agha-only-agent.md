Status: Implemented and verified.

# Agha as the only bundled agent

The bundled catalogue contains only Agha. New Council rosters default to Agha for both member and chair. The built-in Code Plan and Code Review presets use Agha with distinct member lenses. The pull request review plugin still exposes the `review` tool. Agha reaches the gated workflow from the code review skill.

- The focused Agha and Council golden run passed 207 tests and the docs check. It includes a real host run using the bundled Agha definition both as chair and in a child session.
- The scoped catalogue, review plugin, issue tools, computer skill, and evidence checks passed 121 tests.
- Codex and Antigravity both used the sole bundled agent configuration to load the research and code review skills, retrieve the workflow references, and answer the test requests.
- Six supplemental browser assertions remain failing. The matching browser cases already fail on the preceding dev commit.
