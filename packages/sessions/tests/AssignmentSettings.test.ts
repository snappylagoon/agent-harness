import { expect, test } from "bun:test";
import { assignmentReviewOf, effectiveConfig } from "../src/SettingsLadder";
import { widenings } from "../src/SettingsGuard";
import { SessionConfigSchema, sessionConfigOverriddenBy } from "../src/records/Settings";
import { assignmentLifecycleOf, type AssignmentLifecycle } from "../src/services/AssignmentLifecycle";

// Settings are stateless layers: normalize aliases, then apply the higher layer.
test.each([
  { base: { delegation: { review: "reviewer" } }, over: { assignment: { review: "off" } }, review: "off" },
  { base: { assignment: { review: "reviewer" } }, over: { delegation: { review: "off" } }, review: "off" },
  { base: {}, over: { assignment: { review: "off" }, delegation: { review: "reviewer" } }, review: "off" },
])("review precedence: $base -> $over", ({ base, over, review }) => {
  const config = sessionConfigOverriddenBy(SessionConfigSchema.parse(base), SessionConfigSchema.parse(over));
  expect(assignmentReviewOf(config)).toBe(review);
  expect(config.delegation?.review).toBe(review); // old consumers see the same effective setting
});

test.each([
  { base: { maxRunningDelegates: 2 }, over: { maxRunningSubagents: 1 } },
  { base: { maxRunningSubagents: 2 }, over: { maxRunningDelegates: 1 } },
])("slot limit aliases merge by layer: $base -> $over", ({ base, over }) => {
  const config = sessionConfigOverriddenBy({ limits: base }, { limits: over });
  expect(config.limits).toMatchObject({ maxRunningSubagents: 1, maxRunningDelegates: 1 });
});

test.each([
  { base: { maxRunningDelegates: 1 }, over: { maxRunningSubagents: 2 } },
  { base: { maxRunningSubagents: 1 }, over: { maxRunningDelegates: 2 } },
])("slot limit aliases cannot bypass widening checks: $base -> $over", ({ base, over }) => {
  expect(widenings({ limits: base }, { limits: over })).toContain("limits.maxRunningSubagents");
});

const legacy = {} as AssignmentLifecycle;
const canonical = {} as AssignmentLifecycle;
test.each([
  { name: "old host", env: { delegateLifecycle: legacy }, expected: legacy },
  { name: "new host", env: { assignmentLifecycle: canonical, delegateLifecycle: legacy }, expected: canonical },
  { name: "explicitly disabled", env: { assignmentLifecycle: null, delegateLifecycle: legacy }, expected: null },
])("lifecycle seam: $name", ({ env, expected }) => {
  expect(assignmentLifecycleOf(env)).toBe(expected);
});

test("a type-only canonical limit remains visible to legacy runtime consumers", () => {
  const config = effectiveConfig({ config: { limits: { maxRunningSubagents: 3 } } } as never);
  expect(config.limits?.maxRunningDelegates).toBe(3);
});
