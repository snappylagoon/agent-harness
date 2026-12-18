import { expect, test } from "bun:test";

import { PLUGIN_CHANGED_INVALIDATES, invalidatesOf } from "@agent-harness/app/features/events/useBusInvalidation";

import { SampleEvent } from "../../packages/plugin-capability-sample/src/Names";

// E9: what the app refreshes on the capability sample's events. No sample-specific app code: `plugin.<id>.changed` is already mapped.

test.each([
  ["changed", SampleEvent.Changed, PLUGIN_CHANGED_INVALIDATES],
  ["note_added", SampleEvent.NoteAdded, []],
] as const)("the sample's %s event invalidates what the app maps for it", (_name, type, expected) => {
  expect(invalidatesOf(type)).toEqual(expected);
});
