import { describe, expect, test } from "bun:test";

import { NoteName, noteEnabled } from "@agent-harness/host/NoteName";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";

// The notes.enabled session setting: which notes a session gets, and the shape the schema accepts.

describe("noteEnabled", () => {
  const cases: ReadonlyArray<[string, readonly string[] | undefined, NoteName, boolean]> = [
    ["unset: environment on", undefined, NoteName.Environment, true],
    ["unset: git on", undefined, NoteName.Git, true],
    ["unset: user off", undefined, NoteName.User, false],
    ["[user]: user on", ["user"], NoteName.User, true],
    ["[user]: environment off", ["user"], NoteName.Environment, false],
    ["empty: environment off", [], NoteName.Environment, false],
    ["empty: git off", [], NoteName.Git, false],
    ["empty: user off", [], NoteName.User, false],
  ];
  test.each(cases)("%s", (_label, enabled, name, expected) => {
    expect(noteEnabled(enabled === undefined ? {} : { notes: { enabled } }, name)).toBe(expected);
  });
});

describe("notes.enabled schema", () => {
  test("accepts a list of names, rejects other types and keys", () => {
    expect(SessionConfigSchema.safeParse({ notes: { enabled: ["environment"] } }).success).toBe(true);
    expect(SessionConfigSchema.safeParse({ notes: { enabled: [1] } }).success).toBe(false);
    expect(SessionConfigSchema.safeParse({ notes: { other: 1 } }).success).toBe(false);
  });

  test("notes.user takes a name and an email, both strings", () => {
    expect(SessionConfigSchema.safeParse({ notes: { user: { name: "Ada", email: "a@x.io" } } }).success).toBe(true);
    expect(SessionConfigSchema.safeParse({ notes: { user: { name: 1 } } }).success).toBe(false);
  });
});
