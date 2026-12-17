/**
 * The names of the three tools a lead and its delegates talk with (docs/specs/SUBAGENT_UX_PLAN.md, S8), spelled once. The tools are
 * built in `packages/sessions/src/DelegateTalkTools.ts` and mounted by `packages/plugin-tools/src/DelegateTalk.ts`.
 */

/** The lead writes to one of its own delegates, by job id or child session id. */
export const SEND_MESSAGE = "agent_message";
/** The lead reads a delegate's session: its state, its messages, optionally waiting for it. */
export const AGENT_SESSION = "agent_session";
/** A delegate asks its lead a question. */
export const ASK_PARENT = "agent_ask_parent";

export const DELEGATE_TALK_TOOL_NAMES = [SEND_MESSAGE, AGENT_SESSION, ASK_PARENT] as const;

/** The longest `agent_session` waits, in seconds. */
export const AGENT_SESSION_MAX_WAIT_SECONDS = 600;

/** How much of a delegate's session `agent_session` shows. */
export const AgentSessionDetail = { Status: "status", Messages: "messages", Full: "full" } as const;
export type AgentSessionDetail = (typeof AgentSessionDetail)[keyof typeof AgentSessionDetail];

/** The number of recent messages shown when the caller gives none, and the most it may ask for. */
export const AGENT_SESSION_DEFAULT_LAST = 10;
export const AGENT_SESSION_MAX_LAST = 50;

/** Caps on the text `agent_session` returns, in characters. */
export const AGENT_SESSION_MESSAGE_CHARS = 1200;
export const AGENT_SESSION_TOOL_IO_CHARS = 400;
export const AGENT_SESSION_TOTAL_CHARS = 16000;

/** @deprecated removed in step a3 (use `AGENT_SESSION`). */
export const DELEGATE_OUTPUT = AGENT_SESSION;
/** @deprecated removed in step a3 (use `AGENT_SESSION_MAX_WAIT_SECONDS`). */
export const DELEGATE_OUTPUT_MAX_WAIT_SECONDS = AGENT_SESSION_MAX_WAIT_SECONDS;
