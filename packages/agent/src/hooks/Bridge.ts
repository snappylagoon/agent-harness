import type { AiAgentEvent } from "../events/Kinds";
import { HookStatus } from "./Descriptor";
import type { HookEventDescriptor } from "./Descriptor";
import { HOOK_EVENTS } from "./events/index";
import { HOOK_EVENT_NAMES } from "./Names";
import { notificationSink } from "./Notifications";
import type { TurnHooks } from "./TurnHooks";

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

export const BRIDGED_KINDS: ReadonlySet<string> = new Set(READERS.keys());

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
