/**
 * What this project is called, in the one place that says it.
 *
 * To rename it: change `HARNESS_NAME` here, `name` in `package.json`, and the title of `README.md`. Nothing else in
 * `src/` or `tests/` spells the name out: the "name is spelled in one place" scenario (tests/bdd/features/fake/invariants.feature) fails if a second copy appears. It is the name of our
 * own loop in the harness registry (a session type or an agent definition says `harness: "<this>"`), and the client name
 * this process gives an MCP server.
 */
export const HARNESS_NAME = "agent-harness";
