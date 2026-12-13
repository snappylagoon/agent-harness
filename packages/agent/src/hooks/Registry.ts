import { HookStatus, isGateCapability } from "./Descriptor";
import type { HookEventDescriptor } from "./Descriptor";
import { HOOK_EVENTS } from "./events/index";
import { HOOK_EVENT_NAMES, requireHookEvent } from "./Names";
import type { HookEventName } from "./Names";

export { HOOK_EVENTS };

/** The descriptor of an event, by wire name or PascalCase alias; refused when it is neither. */
export function hookDescriptor(name: HookEventName | string): HookEventDescriptor {
  return HOOK_EVENTS[requireHookEvent(name)];
}

/** The events of a status, in catalogue order. */
export function hookEventsWithStatus(status: HookStatus): readonly HookEventDescriptor[] {
  return HOOK_EVENT_NAMES.map((name) => HOOK_EVENTS[name]).filter((descriptor) => descriptor.status === status);
}

/** Whether a hook may decide at the event (its capability is a gate). */
export function isGateEvent(name: HookEventName): boolean {
  return isGateCapability(HOOK_EVENTS[name].capability);
}

/** How many events there are of each status: what the docs and `doctor` report. */
export function hookEventCounts(): Readonly<Record<HookStatus, number>> {
  const counts: Record<HookStatus, number> = { [HookStatus.Emitted]: 0, [HookStatus.Pending]: 0, [HookStatus.Reserved]: 0 };
  for (const name of HOOK_EVENT_NAMES) {
    counts[HOOK_EVENTS[name].status] += 1;
  }
  return counts;
}
