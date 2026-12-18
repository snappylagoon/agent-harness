import { describe, expect, test } from "bun:test";

import { DEFAULT_DELEGATION_REVIEW, DelegationReviewMode } from "@agent-harness/core";
import { SessionConfigSchema, sessionConfigOverriddenBy } from "@agent-harness/sessions/records/Settings";
import type { SessionConfig } from "@agent-harness/sessions/records/Settings";
import { widenings } from "@agent-harness/sessions/SettingsGuard";
import { delegationReviewOf } from "@agent-harness/sessions/SettingsLadder";

// `delegation.review` (docs/CONFIGURATION.md): the ladder reads it, a session may set it freely.

const cfg = (config: object): SessionConfig => SessionConfigSchema.parse(config);
const review = (mode: DelegationReviewMode): SessionConfig => cfg({ delegation: { review: mode } });

describe("delegation.review through the layers", () => {
  const rows: readonly (readonly [string, SessionConfig | null, SessionConfig | null, DelegationReviewMode])[] = [
    ["unset", null, null, DelegationReviewMode.Off],
    ["the type's layer", review(DelegationReviewMode.Reviewer), null, DelegationReviewMode.Reviewer],
    ["the session's layer over the type's", review(DelegationReviewMode.Reviewer), review(DelegationReviewMode.Off), DelegationReviewMode.Off],
    ["the session's layer alone", null, review(DelegationReviewMode.Reviewer), DelegationReviewMode.Reviewer],
  ];
  test.each(rows)("%s", (_name, type, session, expected) => {
    expect(delegationReviewOf(sessionConfigOverriddenBy(type ?? {}, session))).toBe(expected);
  });

  test("the default is off", () => {
    expect(DEFAULT_DELEGATION_REVIEW).toBe(DelegationReviewMode.Off);
  });

  test("an unknown mode is refused by the schema", () => {
    expect(SessionConfigSchema.safeParse({ delegation: { review: "everyone" } }).success).toBe(false);
  });
});

describe("delegation.review is free for a session", () => {
  test("switching it on over a type that sets it off widens nothing", () => {
    expect(widenings(review(DelegationReviewMode.Off), review(DelegationReviewMode.Reviewer))).toEqual([]);
  });
});
