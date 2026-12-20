import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const HARNESS_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.HarnessAvailabilityChanged]: [keys.harnesses.status],
};
