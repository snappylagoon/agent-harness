import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

/** A harness changed its availability state (a login ended, a probe found a change): the Settings > Harnesses list reads again. */
export const HARNESS_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.HarnessAvailabilityChanged]: [keys.harnesses.status],
};
