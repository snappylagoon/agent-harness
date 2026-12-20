import { HookStatus, isGateCapability } from "./Descriptor";
import type { HookEventDescriptor } from "./Descriptor";
import { HOOK_EVENTS } from "./events/index";
import { HOOK_EVENT_NAMES, requireHookEvent } from "./Names";
import type { HookEventName } from "./Names";

export { HOOK_EVENTS };

export function hookDescriptor(name: HookEventName | string): HookEventDescriptor {
  return HOOK_EVENTS[requireHookEvent(name)];
}

export function hookEventsWithStatus(status: HookStatus): readonly HookEventDescriptor[] {
  return HOOK_EVENT_NAMES.map((name) => HOOK_EVENTS[name]).filter((descriptor) => descriptor.status === status);
}

export function isGateEvent(name: HookEventName): boolean {
  return isGateCapability(HOOK_EVENTS[name].capability);
}

export function hookEventCounts(): Readonly<Record<HookStatus, number>> {
  const counts: Record<HookStatus, number> = { [HookStatus.Emitted]: 0, [HookStatus.Pending]: 0, [HookStatus.Reserved]: 0 };
  for (const name of HOOK_EVENT_NAMES) {
    counts[HOOK_EVENTS[name].status] += 1;
  }
  return counts;
}
