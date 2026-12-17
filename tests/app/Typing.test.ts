import { describe, expect, test } from "bun:test";

import { IDLE, TYPING_REPORT_MS, TypingEventType, TypingKind, typingStep } from "@agent-harness/app/features/notifications/Typing";
import type { TypingEvent, TypingState } from "@agent-harness/app/features/notifications/Typing";

const typingAt = (reportedAt: number): TypingState => ({ kind: TypingKind.Typing, reportedAt });
const text = (now: number): TypingEvent => ({ type: TypingEventType.Text, now });
const stop: TypingEvent = { type: TypingEventType.Stop };

describe("the typing report of the composer", () => {
  test.each<[string, TypingState, TypingEvent, boolean | null, TypingState["kind"]]>([
    ["the first text reports typing", IDLE, text(1000), true, TypingKind.Typing],
    ["text within 3 s reports nothing", typingAt(1000), text(1000 + TYPING_REPORT_MS - 1), null, TypingKind.Typing],
    ["text after 3 s reports again", typingAt(1000), text(1000 + TYPING_REPORT_MS), true, TypingKind.Typing],
    ["a stop while typing reports false", typingAt(1000), stop, false, TypingKind.Idle],
    ["a stop while idle reports nothing", IDLE, stop, null, TypingKind.Idle],
  ])("%s", (_name, state, event, report, next) => {
    const step = typingStep(state, event);
    expect(step.report).toBe(report);
    expect(step.state.kind).toBe(next);
  });
});
