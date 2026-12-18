/**
 * The harness port: something that runs the loop of one turn, and what it promises.
 *
 * `IAiHarness.run` takes the turn's first context and the step, and returns how the turn ended, with the events of the turn
 * reaching `step.emit` on the way. Our own graph does that itself. Every other harness is an `AiSignalHarness`: it yields
 * `AiHarnessSignal`s and `drive` does the rest, so it reaches the same events, records and spend.
 */

import type { AiGraphResult } from "../engine/Graph";
import type { AiNode } from "../engine/Node";
import type { AiGraphStep } from "../engine/Step";
import type { AiAgentContext } from "../records/Context";
import { drive, recallInto } from "./Drive";
import type { IAiHarnessServices } from "./Services";
import type { AiHarnessSignal } from "./Signals";
import type { AiCallError, AiResolvedTextSettings } from "@agent-harness/core";

/** What a harness gives, so an agent can refuse a combination that cannot work and a caller relies on no more. */
export type AiHarnessCapabilities = {
  /** Nodes, transitions, offers and assistant routing. */
  readonly graph: boolean;
  /** `graph.*` and `context.*` events. */
  readonly graphEvents: boolean;
  /** A person can approve a call before it runs. */
  readonly approvals: "hold" | "none";
  /** A turn can stop for a person and be resumed, in any process: only our own graph. */
  readonly suspend: boolean;
  /** `cli`, `filesystem`, `network`. */
  readonly needs: ReadonlySet<string>;
};

/** The capabilities of a harness that says nothing: no graph, no approvals, no suspending. */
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
  /** A native vendor model may supply context settings without resolving a gateway offering. Null uses the client. */
  textSettings?(model: string, values: Readonly<Record<string, unknown>>): Promise<AiResolvedTextSettings | AiCallError | null>;
  run(context: AiAgentContext, step: AiGraphStep, options: { closer: AiNode }): Promise<AiGraphResult>;
}

/** A harness that can take a suspended turn up again (`capabilities.suspend`): only our own graph does. */
export interface IAiSuspendingHarness extends IAiHarness {
  resume(context: AiAgentContext, step: AiGraphStep, options: { closer: AiNode; start: string }): Promise<AiGraphResult>;
}

/** A harness that reports in signals. Subclasses write `signals`; running it is `drive`. */
export abstract class AiSignalHarness implements IAiHarness {
  name = "harness";

  capabilities: AiHarnessCapabilities = aiHarnessCapabilities();

  /** Seconds past the turn's deadline `drive` lets a harness that stops itself at it end on its own. */
  grace = 0;

  /** What the harness reports of the turn, given what it may use of it (`IAiHarnessServices`: never the emitter). */
  abstract signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined>;

  /**
   * Stop what the harness has running (its process): called by `drive` when a cancel or a deadline ends the turn, before the
   * stream is closed, since a generator that is waiting cannot be closed until its wait ends.
   */
  stop(): void {
    // nothing runs outside the stream
  }

  /** The seconds the turn in flight has kept a person's time (an approval, a question): the deadline leaves them out. */
  held(): number {
    return 0;
  }

  async run(context: AiAgentContext, step: AiGraphStep, options: { closer: AiNode }): Promise<AiGraphResult> {
    // before the harness reads its context (a CLI's prompt)
    const recalledContext = await recallInto(context, step, this.name);
    const signals = this.signals(recalledContext, step);
    return await drive(signals, recalledContext, step, {
      name: this.name,
      closer: options.closer,
      held: () => this.held(),
      stop: () => this.stop(),
      grace: this.grace,
    });
  }
}
