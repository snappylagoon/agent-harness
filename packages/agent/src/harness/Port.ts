
import type { AiGraphResult } from "../engine/Graph";
import type { AiNode } from "../engine/Node";
import type { AiGraphStep } from "../engine/Step";
import type { AiAgentContext } from "../records/Context";
import { prepareExternalSkills } from "./Catalog";
import { drive, recallInto } from "./Drive";
import type { IAiHarnessServices } from "./Services";
import type { AiHarnessSignal } from "./Signals";
import type { AiCallError } from "@agent-harness/core/Authoring";
import type { AiResolvedTextSettings } from "@agent-harness/core/Authoring";

export type AiHarnessCapabilities = {
  readonly graph: boolean;
  readonly graphEvents: boolean;
  readonly approvals: "hold" | "none";
  readonly suspend: boolean;
  readonly needs: ReadonlySet<string>;
};

export function aiHarnessCapabilities(fields: Partial<AiHarnessCapabilities> = {}): AiHarnessCapabilities {
  return {
    graph: false,
    graphEvents: false,
    approvals: "none",
    suspend: false,
    needs: new Set<string>(),
    ...fields,
  };
}

export interface IAiHarness {
  readonly name: string;
  readonly capabilities: AiHarnessCapabilities;
  textSettings?(model: string, values: Readonly<Record<string, unknown>>): Promise<AiResolvedTextSettings | AiCallError | null>;
  run(context: AiAgentContext, step: AiGraphStep, options: { closer: AiNode }): Promise<AiGraphResult>;
}

export interface IAiSuspendingHarness extends IAiHarness {
  resume(context: AiAgentContext, step: AiGraphStep, options: { closer: AiNode; start: string }): Promise<AiGraphResult>;
}

export abstract class AiSignalHarness implements IAiHarness {
  name = "harness";

  capabilities: AiHarnessCapabilities = aiHarnessCapabilities();

  grace = 0;

  abstract signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined>;

  stop(): void {
  }

  held(): number {
    return 0;
  }

  async run(context: AiAgentContext, step: AiGraphStep, options: { closer: AiNode }): Promise<AiGraphResult> {
    const recalledContext = await recallInto(context, step, this.name);
    const selectedContext = this.capabilities.graph ? recalledContext : await prepareExternalSkills(recalledContext, step);
    const signals = this.signals(selectedContext, step);
    return await drive(signals, selectedContext, step, {
      name: this.name,
      closer: options.closer,
      held: () => this.held(),
      stop: () => this.stop(),
      grace: this.grace,
    });
  }
}
