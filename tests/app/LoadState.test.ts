import { describe, expect, test } from "bun:test";

import { LoadState, isLoaded, loadState } from "@agent-harness/app/client/LoadState";
import type { QueryFacts } from "@agent-harness/app/client/LoadState";
import { HostLink, hostLinkOf } from "@agent-harness/app/features/settings/HostLink";

// (isPending, isError, isFetching, data) -> state: every combination a query can be in, including the retry after a failure.

const facts = (isPending: boolean, isError: boolean, isFetching: boolean, data?: unknown): QueryFacts => ({ isPending, isError, isFetching, data });

describe("loadState", () => {
  test.each([
    ["first request in flight", facts(true, false, true), LoadState.Loading],
    ["a disabled query that never ran", facts(true, false, false), LoadState.Loading],
    ["failed with nothing to show", facts(false, true, false), LoadState.Failed],
    ["failed with stale data, no fetch in flight", facts(false, true, false, [1]), LoadState.Failed],
    ["Retry after a failure with stale data: the retry shows as loading", facts(false, true, true, [1]), LoadState.Loading],
    ["Retry after a failure with stale data of one object", facts(false, true, true, { a: 1 }), LoadState.Loading],
    ["an empty list", facts(false, false, false, []), LoadState.Empty],
    ["an empty list that is refreshing is still empty", facts(false, false, true, []), LoadState.Empty],
    ["a list", facts(false, false, false, [1]), LoadState.Ready],
    ["an object", facts(false, false, false, { a: 1 }), LoadState.Ready],
    ["a list refreshing in the background", facts(false, false, true, [1]), LoadState.Refreshing],
  ] as const)("%s", (_name, query, expected) => {
    expect(loadState(query)).toBe(expected);
  });

  test.each(Object.values(LoadState))("%s: loaded only when there is an answer", (state) => {
    expect(isLoaded(state)).toBe(state === LoadState.Empty || state === LoadState.Ready || state === LoadState.Refreshing);
  });
});

describe("hostLinkOf: the Connection badge", () => {
  test.each([
    ["first check", facts(true, false, true), HostLink.Checking],
    ["reachable", facts(false, false, false, { storage: "x" }), HostLink.Reachable],
    ["a background refresh of a healthy host stays reachable (it was flipping to checking)", facts(false, false, true, { storage: "x" }), HostLink.Reachable],
    ["failed", facts(false, true, false), HostLink.Failed],
    ["Retry after a failure that left stale data: the badge says checking (it stayed failed, with no sign of the retry)", facts(false, true, true, { storage: "x" }), HostLink.Checking],
    ["Retry after a failure with no data", facts(true, false, true), HostLink.Checking],
  ] as const)("%s", (_name, query, expected) => {
    expect(hostLinkOf(query)).toBe(expected);
  });
});
