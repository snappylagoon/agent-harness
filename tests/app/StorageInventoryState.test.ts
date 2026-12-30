import { expect, test } from "bun:test";
import { inventoryState } from "@agent-harness/app/features/settings/StorageInventoryState";
import { storageSnapshot } from "./StorageInventoryFixture";

const snapshot = storageSnapshot();

test.each([
  [undefined, false, false, "idle"],
  [undefined, true, false, "loading"],
  [undefined, false, true, "failed"],
  [undefined, true, true, "loading"],
  [snapshot, false, false, "ready"],
  [snapshot, true, false, "refreshing"],
  [snapshot, false, true, "stale"],
  [snapshot, true, true, "refreshing"],
] as const)("inventory presentation: data=%p fetching=%p error=%p gives %s", (data, isFetching, isError, phase) => {
  const state = inventoryState({ data, isFetching, isError });
  expect(state.phase).toBe(phase);
  expect("snapshot" in state ? state.snapshot : undefined).toBe(data);
});
