import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

/** A login or probe changed availability: refresh both status and the models offered by that account. */
export const HARNESS_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.HarnessAccountUsageChanged]: [keys.usage.accounts],
  [EventType.HarnessAvailabilityChanged]: [keys.harnesses.status, keys.harnesses.models],
};
