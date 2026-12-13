import type { AiAgentEvent } from "../events/Kinds";
import { HookStatus } from "./Descriptor";
import type { HookEventDescriptor } from "./Descriptor";
import { HOOK_EVENTS } from "./events/index";
import { HOOK_EVENT_NAMES } from "./Names";
import { notificationSink } from "./Notifications";
import type { TurnHooks } from "./TurnHooks";

/** The descriptors that read a loop event, by the event kind they read: built once from each descriptor's `source.kinds`. */
const READERS: ReadonlyMap<string, readonly HookEventDescriptor[]> = (() => {
  const byKind = new Map<string, HookEventDescriptor[]>();
  for (const name of HOOK_EVENT_NAMES) {
    const descriptor = HOOK_EVENTS[name];
    if (descriptor.status !== HookStatus.Emitted || descriptor.fromLoop === undefined) {
      continue;
    }
    for (const kind of descriptor.source.kinds) {
      byKind.set(kind, [...(byKind.get(kind) ?? []), descriptor]);
    }
  }
  return byKind;
})();

/** The loop event kinds the bridge reads: what `HookBridge` listens to. */
export const BRIDGED_KINDS: ReadonlySet<string> = new Set(READERS.keys());

/**
 * `HookBridge`: the loop's events become hook events. `sink` is an event sink of the turn: for each loop event it asks the
 * descriptors that read that kind (`fromLoop`) for the payload fields and fires the event through the turn's hooks, stamped
 * with the loop event's own `at` and `seq`. Delivery is queued by the dispatcher, so a turn never waits on a hook, and the
 * sink never throws.
 */
export class HookBridge {
  private readonly hooks: TurnHooks;

  private readonly notify: (event: AiAgentEvent) => void;

  constructor(hooks: TurnHooks) {
    this.hooks = hooks;
    this.notify = notificationSink(hooks);
  }

  readonly sink = (event: AiAgentEvent): void => {
    if (!this.hooks.active) {
      return;
    }
    this.notify(event);
    for (const descriptor of READERS.get(event.kind) ?? []) {
      try {
        const fields = descriptor.fromLoop?.(event) ?? null;
        if (fields !== null) {
          this.hooks.emit(descriptor.name, fields, { at: event.at, seq: event.seq });
        }
      } catch (error) {
        console.warn(`the hook bridge could not read ${event.kind} for ${descriptor.name}`, error);
      }
    }
  };
}
