import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { SubscriptionResult } from "../ws/Messages";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";
import { TERMINAL_CHANGES, TERMINAL_INTENTS, TERMINAL_RESTORES, TERMINAL_STATUSES } from "../wire/Terminals";
import { Terminal, TerminalShell } from "../wire/Views";
import { WatchGap } from "./Subscriptions";

// The terminals domain (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.3 and 6). A terminal is a shell on a pty the host runs. The bytes travel
// as base64 in JSON frames of the existing WebSocket: `terminals.attach` pushes them, `terminals.input` sends them, `terminals.ack`
// tells the host how many characters the client has written to its screen (flow control).

const str = z.string();
const int = z.number().int();
const terminalId = Id.meta({ description: "The terminal's id" });
const b64 = str.meta({ description: "Bytes, base64" });

const NEW = { host: "NEW", hostStatus: "NEW" } as const;

/** What `terminals.attach` pushes (the gap marker first: a loose event object must not swallow it). */
export const TerminalStreamEvent = z.union([
  WatchGap,
  z.object({ kind: z.literal("output"), data_b64: b64, offset: int.meta({ description: "The byte offset of the first byte of `data_b64`; the next event starts at offset plus its length" }) }),
  z.object({ kind: z.literal("resized"), cols: int, rows: int }),
  z.object({ kind: z.literal("exit"), exit_code: int.nullable(), signal: str.nullable().optional() }),
]);

/** What `terminals.watch` pushes. */
export const TerminalChangeEvent = z.union([
  WatchGap,
  z.object({ change: z.enum(TERMINAL_CHANGES), terminal: Terminal }),
]);

export const terminals = methodsOf([
  defineMethod({
    method: "terminals.create",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/terminals`, status: 200 },
    summary: "Open a terminal: a shell on a pty, in a folder the host resolves (an explicit granted folder, else the chat's, else the project's, else the default)",
    params: z.strictObject({
      cwd: str.optional().meta({ description: "A folder: a granted workspace folder or inside one; never a free path" }),
      session_id: Id.optional().meta({ description: "The chat the terminal is for: its folder is the working folder, and it counts toward the per-session limit" }),
      project_id: Id.optional(),
      shell: str.optional().meta({ description: "The id of a shell from `terminals.shells`; default the host's first" }),
      cols: int.min(1).max(1000),
      rows: int.min(1).max(1000),
      title: str.optional(),
      idempotency_key: str.optional().meta({ description: "A repeat with the same key answers the terminal it made" }),
    }),
    result: Terminal,
    errors: ["terminals_not_configured", "terminal_cwd_invalid", "terminal_shell_not_found", "terminal_limit_reached", "session_not_found", "project_not_found", "invalid_input"],
    scope: Scope.TerminalsRun,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/terminals`, status: 200 },
    summary: "The terminals of the host, newest first",
    params: z.strictObject({
      session_id: Id.optional(),
      project_id: Id.optional(),
      status: z.enum(TERMINAL_STATUSES).optional(),
    }),
    result: z.object({ items: z.array(Terminal) }),
    errors: ["terminals_not_configured", "invalid_input"],
    scope: Scope.TerminalsRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/terminals/{id}`, status: 200 },
    summary: "One terminal",
    params: z.strictObject({ id: terminalId }),
    result: Terminal,
    errors: ["terminals_not_configured", "terminal_not_found"],
    scope: Scope.TerminalsRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.close",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/terminals/{id}`, status: 200 },
    summary: "Close a terminal: the shell and its child processes are killed first, then the pty is closed and the terminal forgotten",
    params: z.strictObject({ id: terminalId }),
    result: z.object({ closed: z.boolean() }),
    errors: ["terminals_not_configured", "terminal_not_found"],
    scope: Scope.TerminalsRun,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.update",
    transport: "rest",
    rest: { verb: "PATCH", route: `${HARNESS_PREFIX}/terminals/{id}`, status: 200 },
    summary: "Change a terminal: `shared` lets the agent of a chat read it and type into it (a terminal of the user is private to the user until it is shared), `title` renames it; an `updated` change is sent on `terminals.watch`",
    params: z.strictObject({
      id: terminalId,
      shared: z.boolean().optional().meta({ description: "Share the terminal with the agent (read and type) or take it back; an agent-opened terminal is the agent's own and ignores it" }),
      title: str.min(1).optional(),
    }),
    result: Terminal,
    errors: ["terminals_not_configured", "terminal_not_found", "invalid_input"],
    scope: Scope.TerminalsRun,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.resize",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/terminals/{id}/resize`, status: 200 },
    summary: "Set the size of the pty. One client owns the size: `claim` takes it, `update` changes it only for the owner; other clients letterbox",
    params: z.strictObject({
      id: terminalId,
      cols: int.min(1).max(1000),
      rows: int.min(1).max(1000),
      intent: z.enum(TERMINAL_INTENTS).default("update"),
    }),
    result: z.object({ cols: int, rows: int, owner: z.boolean().meta({ description: "Whether the caller owns the size after the call" }) }),
    errors: ["terminals_not_configured", "terminal_not_found", "invalid_input"],
    scope: Scope.TerminalsRun,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.input",
    transport: "ws",
    summary: "Type into a terminal: bytes, base64, at most the input limit; the host rate-limits",
    params: z.strictObject({ id: terminalId, data_b64: b64 }),
    result: z.object({ bytes: int }),
    errors: ["terminals_not_configured", "terminal_not_found", "terminal_input_too_large", "invalid_input"],
    scope: Scope.TerminalsRun,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "terminals.attach",
    transport: "ws",
    summary: "The output of a terminal as it comes: `output` (base64 bytes and their offset), `resized`, `exit`; replay from `after` out of the ring",
    params: z.strictObject({
      id: terminalId,
      after: str.optional().meta({ description: "The offset to continue from (the last event's offset plus its length)" }),
      restore: z.enum(TERMINAL_RESTORES).optional().meta({ description: "`tail`: when `after` is older than the ring, send the kept screen after the gap marker" }),
    }),
    result: SubscriptionResult,
    errors: ["terminals_not_configured", "terminal_not_found"],
    scope: Scope.TerminalsRun,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/terminals/{id}/output` },
      event: TerminalStreamEvent,
      cursor: "the byte offset after the event, as a string",
      replay: "from `after`, out of the ring (about 1 MB); an `after` older than the ring sends a gap marker, then the tail when `restore` is `tail`. A socket that falls behind is closed with `closed.reason: lagged`: subscribe again from the last cursor",
    },
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.ack",
    transport: "ws",
    summary: "Tell the host how many characters the client has written to its screen since the last ack (flow control: the host pauses the pty above the pause limit of unacked characters and resumes below the resume limit)",
    params: z.strictObject({ id: terminalId, chars: int.min(0) }),
    result: z.object({}),
    errors: ["terminals_not_configured", "terminal_not_found", "invalid_input"],
    scope: Scope.TerminalsRun,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "terminals.watch",
    transport: "ws",
    summary: "The set of terminals as it changes: created, updated (status, title, size), closed; the current terminals first",
    params: z.strictObject({ session_id: Id.optional(), after: str.optional() }),
    result: SubscriptionResult,
    errors: ["terminals_not_configured"],
    scope: Scope.TerminalsRead,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/streams/terminals` },
      event: TerminalChangeEvent,
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`. Without `after` the current terminals first (result.replayed: true), then live",
    },
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "terminals.shells",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/terminal-shells`, status: 200 },
    summary: "The shells the host found, for a picker; the first is the default",
    params: z.strictObject({}),
    result: z.object({ items: z.array(TerminalShell) }),
    errors: ["terminals_not_configured"],
    scope: Scope.TerminalsRead,
    ...NEW,
    idempotent: true,
  }),
]);
