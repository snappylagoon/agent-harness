// What the composer tells presence: the person is typing in a session. Only the fact is reported, never the text. A pure step decides when a report is sent
// (at most one `typing: true` every 3 s while the text changes; `typing: false` when the text is empty, on send or blur); a tiny module store hands the
// current fact to `usePresence`, the one place that sends presence, so its 15 s heartbeat repeats it.
//
//   Idle   --text (not empty)-------------> Typing   report true
//   Typing --text, 3 s since last report--> Typing   report true
//   Typing --text, sooner-----------------> Typing   no report
//   Typing --stop (empty, send, blur)------> Idle     report false
//   Idle   --stop-------------------------> Idle     no report

/** At most one `typing: true` report in this time. */
export const TYPING_REPORT_MS = 3_000;

export const TypingKind = { Idle: "idle", Typing: "typing" } as const;
export type TypingKind = (typeof TypingKind)[keyof typeof TypingKind];

export type TypingState = { readonly kind: typeof TypingKind.Idle } | { readonly kind: typeof TypingKind.Typing; readonly reportedAt: number };

export const TypingEventType = { Text: "text", Stop: "stop" } as const;
export type TypingEvent = { readonly type: typeof TypingEventType.Text; readonly now: number } | { readonly type: typeof TypingEventType.Stop };

export const IDLE: TypingState = { kind: TypingKind.Idle };

/** The next state, and the `typing` value to report (null: send nothing). */
export function typingStep(state: TypingState, event: TypingEvent): { readonly state: TypingState; readonly report: boolean | null } {
  if (event.type === TypingEventType.Stop) {
    return state.kind === TypingKind.Typing ? { state: IDLE, report: false } : { state, report: null };
  }
  if (state.kind === TypingKind.Idle || event.now - state.reportedAt >= TYPING_REPORT_MS) {
    return { state: { kind: TypingKind.Typing, reportedAt: event.now }, report: true };
  }
  return { state, report: null };
}

let typingIn: string | null = null;

/** The session the person is typing in now, or null. */
export const typingSession = (): string | null => typingIn;

export function setTypingSession(sessionId: string | null): void {
  typingIn = sessionId;
}
