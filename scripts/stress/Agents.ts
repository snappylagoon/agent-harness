// The two catalog agents of the orchestrator scenario (R13): a lead that may delegate to `builder`, and the `builder` itself.
// The lead's model is the mock, so the texts only have to be valid definitions (docs/AGENTS.md). The host reads them from AGENT_HARNESS_AGENTS_DIR.
export const ORCH_LEAD_AGENT = "orchestrator";
export const ORCH_CHILD_AGENT = "builder";
/** The env var of the user's agents folder (docs/AGENTS.md). */
export const AGENTS_DIR_ENV = "AGENT_HARNESS_AGENTS_DIR";

/** File name to file text. */
export const ORCH_AGENT_FILES: Readonly<Record<string, string>> = {
  [`${ORCH_LEAD_AGENT}.agent.yaml`]: `version: 1
agent: ${ORCH_LEAD_AGENT}
description: Stress lead that starts sub-agents in the background
instructions: |
  Start the sub-agents the brief asks for and answer briefly.
delegates: [${ORCH_CHILD_AGENT}]
`,
  [`${ORCH_CHILD_AGENT}.agent.yaml`]: `version: 1
agent: ${ORCH_CHILD_AGENT}
description: Stress sub-agent that does a short piece of work
instructions: |
  Do the short task and report briefly.
`,
};
