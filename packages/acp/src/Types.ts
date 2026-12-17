/**
 * ACP message types. camelCase as on the wire (ACP is a third-party wire format, like OpenRouter's).
 * Source: agentclientprotocol.com protocol/schema (checked 2026-12-17). Every object may also carry
 * `_meta`; it is left out here except where a caller needs it.
 */
import {
  AcpContentBlockType,
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpPlanEntryPriority,
  AcpPlanEntryStatus,
  AcpSessionUpdateKind,
  AcpStopReason,
  AcpToolCallContentType,
  AcpToolCallStatus,
  AcpToolKind,
} from "./Methods.ts";

export type AcpMeta = Record<string, unknown>;

// ---- initialize and authenticate -----------------------------------------------------------

export interface AcpImplementation {
  name: string;
  version: string;
  title?: string | null;
}

export interface AcpClientCapabilities {
  fs?: { readTextFile?: boolean; writeTextFile?: boolean };
  terminal?: boolean;
  auth?: { terminal?: boolean };
  _meta?: AcpMeta;
}

export interface AcpPromptCapabilities {
  image?: boolean;
  audio?: boolean;
  embeddedContext?: boolean;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: AcpPromptCapabilities;
  mcpCapabilities?: { http?: boolean; sse?: boolean };
  sessionCapabilities?: Record<string, unknown>;
  _meta?: AcpMeta;
}

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string | null;
  /** `agent` (default) or `terminal`. */
  type?: string;
  _meta?: AcpMeta;
}

export interface AcpInitializeParams {
  protocolVersion: number;
  clientCapabilities?: AcpClientCapabilities;
  clientInfo?: AcpImplementation;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: AcpImplementation;
  authMethods?: AcpAuthMethod[];
}

export interface AcpAuthenticateParams {
  methodId: string;
}
export type AcpAuthenticateResult = Record<string, never> | { _meta?: AcpMeta };

// ---- sessions -----------------------------------------------------------------------------

export interface AcpEnvVariable {
  name: string;
  value: string;
}
export interface AcpHttpHeader {
  name: string;
  value: string;
}

export type AcpMcpServer =
  | { type?: "stdio"; name: string; command: string; args: string[]; env: AcpEnvVariable[] }
  | { type: "http" | "sse"; name: string; url: string; headers: AcpHttpHeader[] };

export interface AcpSessionMode {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpSessionModeState {
  currentModeId: string;
  availableModes: AcpSessionMode[];
}

export interface AcpNewSessionParams {
  cwd: string;
  mcpServers: AcpMcpServer[];
  additionalDirectories?: string[];
}
export interface AcpNewSessionResult {
  sessionId: string;
  modes?: AcpSessionModeState | null;
  configOptions?: unknown[] | null;
}

export interface AcpLoadSessionParams {
  sessionId: string;
  cwd: string;
  mcpServers: AcpMcpServer[];
}
export interface AcpLoadSessionResult {
  modes?: AcpSessionModeState | null;
  configOptions?: unknown[] | null;
}

export interface AcpSetModeParams {
  sessionId: string;
  modeId: string;
}

export interface AcpCancelParams {
  sessionId: string;
}

// ---- content ------------------------------------------------------------------------------

export interface AcpAnnotations {
  audience?: string[] | null;
  priority?: number | null;
  lastModified?: string | null;
}

export type AcpContentBlock =
  | { type: typeof AcpContentBlockType.Text; text: string; annotations?: AcpAnnotations | null }
  | { type: typeof AcpContentBlockType.Image; data: string; mimeType: string; uri?: string | null }
  | { type: typeof AcpContentBlockType.Audio; data: string; mimeType: string }
  | {
      type: typeof AcpContentBlockType.ResourceLink;
      uri: string;
      name: string;
      mimeType?: string | null;
      title?: string | null;
      description?: string | null;
      size?: number | null;
    }
  | {
      type: typeof AcpContentBlockType.Resource;
      resource: { uri: string; mimeType?: string | null; text?: string; blob?: string };
    };

export interface AcpPromptParams {
  sessionId: string;
  prompt: AcpContentBlock[];
}
export interface AcpPromptResult {
  stopReason: AcpStopReason;
}

// ---- tool calls ---------------------------------------------------------------------------

export type AcpToolCallContent =
  | { type: typeof AcpToolCallContentType.Content; content: AcpContentBlock }
  | { type: typeof AcpToolCallContentType.Diff; path: string; oldText?: string | null; newText: string }
  | { type: typeof AcpToolCallContentType.Terminal; terminalId: string };

export interface AcpToolCallLocation {
  path: string;
  line?: number | null;
}

export interface AcpToolCall {
  toolCallId: string;
  title: string;
  kind?: AcpToolKind;
  status?: AcpToolCallStatus;
  content?: AcpToolCallContent[];
  locations?: AcpToolCallLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

export interface AcpToolCallUpdateFields {
  toolCallId: string;
  title?: string | null;
  kind?: AcpToolKind | null;
  status?: AcpToolCallStatus | null;
  content?: AcpToolCallContent[] | null;
  locations?: AcpToolCallLocation[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
}

// ---- plan, commands, modes ----------------------------------------------------------------

export interface AcpPlanEntry {
  content: string;
  priority: AcpPlanEntryPriority;
  status: AcpPlanEntryStatus;
}

export interface AcpAvailableCommand {
  name: string;
  description: string;
  input?: { hint: string } | null;
}

// ---- session/update -----------------------------------------------------------------------

export interface AcpContentChunk {
  content: AcpContentBlock;
  messageId?: string | null;
}

export type AcpSessionUpdate =
  | ({ sessionUpdate: typeof AcpSessionUpdateKind.UserMessageChunk } & AcpContentChunk)
  | ({ sessionUpdate: typeof AcpSessionUpdateKind.AgentMessageChunk } & AcpContentChunk)
  | ({ sessionUpdate: typeof AcpSessionUpdateKind.AgentThoughtChunk } & AcpContentChunk)
  | ({ sessionUpdate: typeof AcpSessionUpdateKind.ToolCall } & AcpToolCall)
  | ({ sessionUpdate: typeof AcpSessionUpdateKind.ToolCallUpdate } & AcpToolCallUpdateFields)
  | { sessionUpdate: typeof AcpSessionUpdateKind.Plan; entries: AcpPlanEntry[] }
  | { sessionUpdate: typeof AcpSessionUpdateKind.AvailableCommandsUpdate; availableCommands: AcpAvailableCommand[] }
  | { sessionUpdate: typeof AcpSessionUpdateKind.CurrentModeUpdate; currentModeId: string }
  | { sessionUpdate: typeof AcpSessionUpdateKind.ConfigOptionUpdate; configOptions: unknown[] }
  | { sessionUpdate: typeof AcpSessionUpdateKind.SessionInfoUpdate; title?: string | null; updatedAt?: string | null }
  | { sessionUpdate: typeof AcpSessionUpdateKind.UsageUpdate; [field: string]: unknown };

export interface AcpSessionUpdateParams {
  sessionId: string;
  update: AcpSessionUpdate;
}

/** Narrow a session update to one kind. */
export function isAcpSessionUpdate<K extends AcpSessionUpdateKind>(
  update: AcpSessionUpdate,
  kind: K,
): update is Extract<AcpSessionUpdate, { sessionUpdate: K }> {
  return update.sessionUpdate === kind;
}

const KNOWN_UPDATE_KINDS: ReadonlySet<string> = new Set(Object.values(AcpSessionUpdateKind));

/**
 * Read the params of a `session/update` notification. Returns undefined when the shape is wrong
 * or the update kind is one this package does not know (newer agents add kinds: ignore them).
 */
export function parseAcpSessionUpdate(params: unknown): AcpSessionUpdateParams | undefined {
  if (params === null || typeof params !== "object") return undefined;
  const p = params as { sessionId?: unknown; update?: unknown };
  if (typeof p.sessionId !== "string" || p.update === null || typeof p.update !== "object") return undefined;
  const kind = (p.update as { sessionUpdate?: unknown }).sessionUpdate;
  if (typeof kind !== "string" || !KNOWN_UPDATE_KINDS.has(kind)) return undefined;
  return { sessionId: p.sessionId, update: p.update as AcpSessionUpdate };
}

// ---- permission ---------------------------------------------------------------------------

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: AcpPermissionOptionKind;
}

export interface AcpRequestPermissionParams {
  sessionId: string;
  toolCall: AcpToolCallUpdateFields;
  options: AcpPermissionOption[];
}

export type AcpRequestPermissionOutcome =
  | { outcome: typeof AcpPermissionOutcome.Selected; optionId: string }
  | { outcome: typeof AcpPermissionOutcome.Cancelled };

export interface AcpRequestPermissionResult {
  outcome: AcpRequestPermissionOutcome;
}

// ---- client file system and terminal (typed for completeness; agha acp v1 does not use them) --

export interface AcpReadTextFileParams {
  sessionId: string;
  path: string;
  line?: number | null;
  limit?: number | null;
}
export interface AcpReadTextFileResult {
  content: string;
}
export interface AcpWriteTextFileParams {
  sessionId: string;
  path: string;
  content: string;
}

export interface AcpTerminalCreateParams {
  sessionId: string;
  command: string;
  args?: string[];
  env?: AcpEnvVariable[];
  cwd?: string | null;
  outputByteLimit?: number | null;
}
export interface AcpTerminalCreateResult {
  terminalId: string;
}
export interface AcpTerminalRefParams {
  sessionId: string;
  terminalId: string;
}
export interface AcpTerminalExitStatus {
  exitCode?: number | null;
  signal?: string | null;
}
export interface AcpTerminalOutputResult {
  output: string;
  truncated: boolean;
  exitStatus?: AcpTerminalExitStatus | null;
}
