
export const CATALOG_DELEGATE_PREFIX = "agent_";

export const AGENT_LIST = "agent_list";
export const AGENT_START = "agent_start";
export const AGENT_START_MAX = 10;
export const SEND_MESSAGE = "agent_message";
export const AGENT_SESSION = "agent_session";
export const ASK_PARENT = "agent_ask_parent";
export const AGENT_STOP = "agent_stop";

export const DELEGATE_TALK_TOOL_NAMES = [SEND_MESSAGE, AGENT_SESSION, ASK_PARENT, AGENT_STOP] as const;

export const AgentSessionDetail = { Status: "status", Messages: "messages", Full: "full" } as const;
export type AgentSessionDetail = (typeof AgentSessionDetail)[keyof typeof AgentSessionDetail];

export const AGENT_SESSION_DEFAULT_LAST = 10;
export const AGENT_SESSION_MAX_LAST = 50;

export const AGENT_SESSION_MESSAGE_CHARS = 1200;
export const AGENT_SESSION_TOOL_IO_CHARS = 400;
export const AGENT_SESSION_TOTAL_CHARS = 16000;

