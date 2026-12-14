import { expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { hostPublishes } from "@agent-harness/app/features/events/invalidation";
import { ISSUES_FALLBACK_POLL_MS, issuesPollInterval } from "@agent-harness/app/features/board/useBoard";

// The board polls only against a host that does not publish `issue.*` (`features.event_types`); the issue.* events invalidate `keys.issues.all`
// otherwise (rows in BusRefresh.test.ts).
const interval = async (eventTypes: readonly string[] | null): Promise<number | false> => {
  const demo = createDemoBackend({ validate: true, eventTypes });
  return issuesPollInterval(hostPublishes((await demo.client.meta.info()).features.eventTypes, "issue"));
};

test("an old host without event_types keeps the board poll", async () => {
  expect(await interval(null)).toBe(ISSUES_FALLBACK_POLL_MS);
});

test("a host that lists issue.* turns the poll off", async () => {
  expect(await interval([EventType.IssueCreated])).toBe(false);
});
