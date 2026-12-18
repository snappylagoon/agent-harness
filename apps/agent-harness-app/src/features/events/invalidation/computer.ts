import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

/** The computer events make no query stale: the app drains them (features/computer/Automation.ts). They are listed so the stream subscribes to them. */
export const COMPUTER_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.ComputerActionChanged]: [],
  [EventType.ComputerGrantChanged]: [],
};
