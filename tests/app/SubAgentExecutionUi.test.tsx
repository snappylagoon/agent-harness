import { afterEach, describe, expect, test } from "bun:test";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient, keys } from "@agent-harness/app/client/Query";
import { SubAgentGroup } from "@agent-harness/app/features/chat/SubAgentRows";
import type { SubAgentExecution } from "@agent-harness/app/features/subagents/ExecutionDetails";
import { GroupKind } from "@agent-harness/app/features/subagents/Rows";
import { cleanup, fireEvent, render, releaseDom, within } from "./Dom";

releaseDom();
afterEach(cleanup);

const cases: { name: string; execution: SubAgentExecution; values: string[] }[] = [
  { name: "an override differs from the effective level", execution: { model: "lab/child-model", requestedReasoning: "high", effectiveReasoning: "medium", reasoningSource: "delegate_override" }, values: ["lab/child-model", "high", "medium", "delegate_override"] },
  { name: "off is a recorded value", execution: { model: "lab/child-model", requestedReasoning: "off", effectiveReasoning: "off", reasoningSource: "session" }, values: ["lab/child-model", "off", "off", "session"] },
  { name: "an older child has only its model", execution: { model: "lab/old-model" }, values: ["lab/old-model", "Not recorded", "Not recorded", "Not recorded"] },
  { name: "partial records do not infer missing values", execution: { model: null, requestedReasoning: "high", effectiveReasoning: null, reasoningSource: null }, values: ["Not recorded", "high", "Not recorded", "Not recorded"] },
];

describe("sub-agent execution disclosure", () => {
  for (const { name, execution, values } of cases) {
    test(name, () => {
      const query = createQueryClient();
      query.setQueryData(keys.sessions.root("lead"), { rootId: "lead", projectId: null });
      query.setQueryData(keys.agents.of({ sessionId: "lead" }), [
        { id: "other", agentRef: "other", model: "lab/other-model", requestedReasoning: "low" },
        { id: "child", agentRef: "researcher", title: "Child task", task: "Child task", agentState: "done", agentStateCause: null, startedAt: null, endedAt: null, totalTokens: 0, ...execution },
      ]);
      const ui = render(
        <ClientProvider value={{ mode: "demo", client: {} as AgentClient, label: "Fake" }}>
          <QueryClientProvider client={query}>
            <SubAgentGroup kind={GroupKind.KickedOff} sessionId="lead" entries={[{ key: "call#0", sessionId: "child", agentRef: "researcher", task: "Child task", result: null }]} />
          </QueryClientProvider>
        </ClientProvider>,
      );
      expect(ui.queryByRole("definition")).toBeNull();
      const trigger = ui.container.querySelector<HTMLButtonElement>("[data-slot=subagent-trigger]")!;
      fireEvent.click(trigger);
      const details = within(ui.getByLabelText("Sub-agent execution details"));
      expect(details.getAllByRole("term").map((term) => term.textContent)).toEqual(["Model", "Requested reasoning", "Effective reasoning", "Reasoning source"]);
      expect(details.getAllByRole("definition").map((value) => value.textContent)).toEqual(values);
      query.clear();
    });
  }
});
