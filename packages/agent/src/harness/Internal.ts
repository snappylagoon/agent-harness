/** `InternalHarness`: our own loop, the graph and its nodes, as one harness among others. */

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import type { AiGraph, AiGraphResult } from "../engine/Graph";
import type { AiNode } from "../engine/Node";
import type { AiGraphStep } from "../engine/Step";
import type { AiAgentContext } from "../records/Context";
import { aiHarnessCapabilities } from "./Port";
import type { IAiSuspendingHarness } from "./Port";

/** What our own loop is called in the registry: `HARNESS_NAME` (packages/core/src/Identity.ts), the one place the name is spelled. */
export const INTERNAL_HARNESS_NAME: string = HARNESS_NAME;

export const INTERNAL_HARNESS_CAPABILITIES = aiHarnessCapabilities({
  graph: true,
  graphEvents: true,
  approvals: "hold",
  suspend: true,
});

export class InternalHarness implements IAiSuspendingHarness {
  static readonly harnessName = INTERNAL_HARNESS_NAME;

  static readonly harnessCapabilities = INTERNAL_HARNESS_CAPABILITIES;

  readonly name = INTERNAL_HARNESS_NAME;

  readonly capabilities = INTERNAL_HARNESS_CAPABILITIES;

  constructor(readonly graph: AiGraph) {}

  // the closer is the graph's own: this harness never takes one in
  async run(context: AiAgentContext, step: AiGraphStep): Promise<AiGraphResult> {
    return await this.graph.run(context, { step });
  }

  /** Go on with a suspended turn: its graph, entered again at the node `start` (the suspension's). */
  async resume(
    context: AiAgentContext,
    step: AiGraphStep,
    options: { closer: AiNode; start: string },
  ): Promise<AiGraphResult> {
    return await this.graph.run(context, { step, start: options.start });
  }
}
