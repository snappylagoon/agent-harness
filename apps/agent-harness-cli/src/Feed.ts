import { LOOP_EVENTS, SESSION_EVENTS, TurnState } from "@agent-harness/protocol";

// The turn feed's event kinds come from the protocol's catalogue, never a literal of ours: `FEED.toolApprovalRequested` is the kind
// `tool.approval_requested`. A kind the catalogue renames fails here, when the program loads.

const camel = (kind: string): string => kind.replace(/[._]([a-z])/g, (_, letter: string) => letter.toUpperCase());
const KINDS = new Map([...LOOP_EVENTS, ...SESSION_EVENTS].map((spec) => [camel(spec.kind), spec.kind]));

function kindOf(name: string): string {
  const kind = KINDS.get(name);
  if (kind === undefined) {
    throw new Error(`the protocol has no feed event ${name}`);
  }
  return kind;
}

export const FEED = {
  delta: kindOf("modelDelta"),
  appended: kindOf("messageAppended"),
  toolStarted: kindOf("toolStarted"),
  toolResult: kindOf("toolResult"),
  toolApprovalRequested: kindOf("toolApprovalRequested"),
  toolApprovalDenied: kindOf("toolApprovalDenied"),
  askRequested: kindOf("askRequested"),
  permissionRequested: kindOf("permissionRequested"),
  modelFailed: kindOf("modelFailed"),
  turnEnded: kindOf("turnEnded"),
} as const;

/** A feed event as the CLI reads it: `kind` and whatever the kind carries (camelCase, as the protocol keeps it). */
export type FeedEvent = { readonly kind: string; readonly [key: string]: any };

/** The event of a feed line (`{ v, c, e }`). */
export const eventOf = (line: unknown): FeedEvent => ((line as { e?: FeedEvent }).e ?? { kind: "" }) as FeedEvent;

/** The turn state that means the answer was given. */
export const FINAL_STATE: string = TurnState.enum.final_answer;
