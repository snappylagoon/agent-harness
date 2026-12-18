import { expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { keys } from "@agent-harness/app/client/Query";
import { COMPUTER_INVALIDATES } from "@agent-harness/app/features/events/invalidation/computer";
import { invalidatesOf } from "@agent-harness/app/features/events/useBusInvalidation";

test("every computer event type has a row that makes the computer status stale", () => {
  const computerTypes = Object.values(EventType).filter((type) => type.startsWith("computer."));
  expect(computerTypes.length).toBeGreaterThanOrEqual(4);
  for (const type of computerTypes) {
    expect(COMPUTER_INVALIDATES[type]).toEqual([keys.computer.all]);
    expect(invalidatesOf(type)).toEqual([keys.computer.all]);
  }
});

test("the status key of a session sits under the computer family key", () => {
  expect(keys.computer.status("s1").slice(0, keys.computer.all.length)).toEqual([...keys.computer.all]);
});

test("a change of the computer profiles makes the profile list stale, not the status", () => {
  expect(COMPUTER_INVALIDATES[EventType.ComputerProfilesChanged]).toEqual([keys.commands.computerProfiles]);
  expect(invalidatesOf(EventType.ComputerProfilesChanged)).toEqual([keys.commands.computerProfiles]);
});
