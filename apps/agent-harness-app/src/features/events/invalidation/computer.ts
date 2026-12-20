import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const COMPUTER_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.ComputerActionChanged]: [keys.computer.all],
  [EventType.ComputerGrantChanged]: [keys.computer.all],
  [EventType.ComputerTakeoverDetected]: [keys.computer.all],
  [EventType.ComputerPersonResumed]: [keys.computer.all],
  [EventType.ComputerProfilesChanged]: [keys.commands.computerProfiles],
};
