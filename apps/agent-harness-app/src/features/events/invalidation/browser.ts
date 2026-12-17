import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const BROWSER_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.BrowserActionChanged]: [keys.browser.all],
  [EventType.BrowserLoginWallDetected]: [keys.browser.all],
  [EventType.BrowserPersonResumed]: [keys.browser.all],
  [EventType.BrowserGrantChanged]: [keys.browser.all],
  [EventType.BrowserProfilesChanged]: [keys.commands.browserProfiles],
};
