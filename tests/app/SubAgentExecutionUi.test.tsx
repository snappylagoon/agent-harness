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
  {
    name: "requested medium differs from canonical dispatched high without provider confirmation",
    execution: { model: "deepseek:deepseek-flash", execution: { harness: "agent-harness", requested: { model: "deepseek:deepseek-flash", reasoning: "medium" }, modelSource: "override", reasoningSource: "override", effective: { model: "deepseek:deepseek-flash", reasoning: "high", source: "dispatched_request" } } },
    values: ["deepseek:deepseek-flash", "deepseek:deepseek-flash", "deepseek:deepseek-flash", "medium", "high", "override", "dispatched_request"],
  },
  {
    name: "an override differs from result context settings",
    execution: { model: "lab/latest-model", execution: { requested: { model: "lab/requested-model", reasoning: "high" }, modelSource: "override", reasoningSource: "override", effective: { model: "lab/effective-model", reasoning: "medium", source: "result_context" } } },
    values: ["lab/latest-model", "lab/requested-model", "lab/effective-model", "high", "medium", "override", "result_context"],
  },
  {
    name: "off is recorded with resolved settings evidence",
    execution: { model: "lab/child-model", execution: { requested: { model: "lab/child-model", reasoning: "off" }, modelSource: "inherited", reasoningSource: "inherited", effective: { model: "lab/child-model", reasoning: "off", source: "resolved_settings" } } },
    values: ["lab/child-model", "lab/child-model", "lab/child-model", "off", "off", "inherited", "resolved_settings"],
  },
  {
    name: "an older child has only its model",
    execution: { model: "lab/old-model" },
    values: ["lab/old-model", "Not recorded", "Not recorded", "Not recorded", "Not recorded", "Not recorded", "Not recorded"],
  },
  {
    name: "unknown effective settings do not inherit requested values",
    execution: { model: null, execution: { requested: { model: "lab/requested-model", reasoning: "high" }, modelSource: "default", reasoningSource: "default", effective: { model: null, reasoning: null, source: "unknown" } } },
    values: ["Not recorded", "lab/requested-model", "Not recorded", "high", "Not recorded", "default", "unknown"],
  },
  {
    name: "nullable recorded selections remain missing",
    execution: { model: null, execution: { requested: { model: null, reasoning: null }, modelSource: "unknown", reasoningSource: "unknown", effective: { model: null, reasoning: null, source: "resolved_settings" } } },
    values: ["Not recorded", "Not recorded", "Not recorded", "Not recorded", "Not recorded", "unknown", "resolved_settings"],
  },
];

describe("sub-agent execution disclosure", () => {
  for (const { name, execution, values } of cases) {
    test(name, () => {
      const query = createQueryClient();
      query.setQueryData(keys.sessions.root("lead"), { rootId: "lead", projectId: null });
      query.setQueryData(keys.subagents.of({ sessionId: "lead" }), [
        { id: "other", agentRef: "other", model: "lab/other-model", execution: { requested: { model: "lab/other-model", reasoning: "low" }, reasoningSource: "override", effective: { model: "lab/other-model", reasoning: "low", source: "result_context" } } },
        { id: "child", labels: { subagent_name: "QA-1" }, agentRef: "researcher", title: "Child task", task: "Child task", agentState: "done", agentStateCause: null, startedAt: null, endedAt: null, totalTokens: 0, ...execution },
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
      expect(trigger.getAttribute("aria-label")).toBe("Started QA-1");
      fireEvent.click(trigger);
      const drawer = ui.getByRole("button", { name: "Execution details" });
      expect(drawer.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(drawer);
      const details = within(ui.getByLabelText("Sub-agent execution details"));
      expect(details.getAllByRole("term").map((term) => term.textContent)).toEqual(["Harness", "Model", "Requested model", "Effective model", "Requested reasoning", "Effective reasoning", "Reasoning source", "Effective evidence source"]);
      expect(details.getAllByRole("definition").map((value) => value.textContent)).toEqual([execution.execution?.harness ?? "Not recorded", ...values]);
      fireEvent.click(drawer);
      expect(drawer.getAttribute("aria-expanded")).toBe("false");
      query.clear();
    });
  }
});
