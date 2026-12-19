/**
 * `IAiHarnessServices`: what a harness may use of the turn, and nothing else.
 *
 * `AiGraphStep` is the graph's frame: it carries the emitter, the routing, the offers, everything a node may use. A harness
 * that is not our graph needs a handful of those, and a package outside `agent/` must not reach into the engine for them. So
 * this is the whole of what a harness may read of a turn: the services that answer a person, run our tools and reach a model,
 * the clock and the ids, and whether the turn was canceled. `AiGraphStep` satisfies it as it is. A harness never *emits*: it
 * reports signals, and `drive` makes the events.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import type { Clock } from "@agent-harness/core/Clock";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import type { IdFactory } from "@agent-harness/core/Ids";
import type { AiApprover } from "../tools/Approval";
import type { IAiJobHost } from "../tools/Jobs";
import type { IAiDelegateRunner } from "../Delegates";
import type { AiToolAccess, IAiToolRuntime } from "../tools/Contract";
import type { AiPermissionSettings } from "../tools/Permissions";
import type { AiToolSet } from "../tools/Toolset";

/** Whether the turn was canceled, and a wait that ends when it is. */
export interface IAiCancelView {
  /** The reason, once a cancel was asked for; `null` before. */
  readonly requested: string | null;
  wait(): Promise<string>;
}

export interface IAiHarnessServices {
  /** The client: what an address means, and a model call. */
  readonly generator: IAiGenerator;
  /** Runs our tools. */
  readonly tools: IAiToolRuntime | null;
  /** What the agent may use of them, resolved for this turn. */
  readonly toolset: AiToolSet;
  /** The person, for any ask. */
  readonly approver: AiApprover | null;
  /** Seconds a person has to answer a question; `null` waits. */
  readonly askTimeout: number | null;
  /** Seconds a person has to answer an approval; `null` waits. */
  readonly approvalTimeout: number | null;
  /** Draws an id. */
  readonly ids: IdFactory;
  /** Who asked. */
  readonly caller: AiCaller | null;
  /** Calls up to this access run without asking. */
  readonly autoApprove: AiToolAccess | null;
  /** The turn's mode and rules: its ask rules win over a CLI's allow-list. */
  readonly permissions: AiPermissionSettings | null;
  /** Maximum tool access ceiling for the agent (e.g. `read` for read-only agents); `null` or absent: unrestricted. */
  readonly toolAccess?: AiToolAccess | null;
  readonly cancellation: IAiCancelView;
  /** The clock of the turn: `clock.now()` is the turn's time (a plain-object step has no `now()` method). */
  readonly clock: Clock;
  /** Where a background tool's call starts its job, for this turn; none: it runs inline. */
  readonly jobs?: IAiJobHost | null;
  /** What runs a delegate in a child session; none: the delegate runs in memory. */
  readonly delegates?: IAiDelegateRunner | null;
}
