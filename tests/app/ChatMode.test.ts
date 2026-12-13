import { describe, expect, test } from "bun:test";

import { LoadState } from "@agent-harness/app/client/LoadState";
import { ChatMode, Mutation, actionsOff, modeOf, mutationOf } from "@agent-harness/app/screens/chat/ChatMode";
import type { ChatFacts } from "@agent-harness/app/screens/chat/ChatMode";

const facts = (change: Partial<ChatFacts>): ChatFacts => ({ transcript: LoadState.Ready, hasTurns: true, archived: false, running: false, mutation: null, ...change });

describe("modeOf", () => {
  test.each([
    ["first read in flight, nothing to show", { transcript: LoadState.Loading, hasTurns: false }, ChatMode.Loading],
    ["a failed read with nothing to show (it was drawn as a blank thread)", { transcript: LoadState.Failed, hasTurns: false }, ChatMode.Failed],
    ["a failed reload keeps the turns it has", { transcript: LoadState.Failed, hasTurns: true }, ChatMode.Idle],
    ["an empty session is idle", { transcript: LoadState.Empty, hasTurns: false }, ChatMode.Idle],
    ["archived", { archived: true }, ChatMode.Archived],
    ["archived and a call in flight: archived wins", { archived: true, mutation: Mutation.Send }, ChatMode.Archived],
    ["a call in flight", { mutation: Mutation.Branch }, ChatMode.Mutating],
    ["a call in flight over a running turn", { mutation: Mutation.Cancel, running: true }, ChatMode.Mutating],
    ["a running turn", { running: true }, ChatMode.Running],
    ["nothing going on", {}, ChatMode.Idle],
  ] as const)("%s", (_name, change, expected) => {
    expect(modeOf(facts(change as Partial<ChatFacts>))).toBe(expected);
  });
});

describe("mutationOf", () => {
  const none = { send: false, regenerate: false, answer: false, cancel: false, branch: false };
  test.each([
    ["none", none, null],
    ["branch alone (it was not part of busy: a second click double-fired)", { ...none, branch: true }, Mutation.Branch],
    ["cancel alone (same)", { ...none, cancel: true }, Mutation.Cancel],
    ["the first in order when two", { ...none, regenerate: true, branch: true }, Mutation.Regenerate],
  ] as const)("%s", (_name, pending, expected) => {
    expect(mutationOf(pending)).toBe(expected);
  });
});

describe("actionsOff", () => {
  test.each(Object.values(ChatMode))("%s", (mode) => {
    expect(actionsOff(mode)).toBe(mode === ChatMode.Archived || mode === ChatMode.Mutating);
  });
});
