import { AgentError, CLIENT_ERROR_CODES, WireErrorCode, assertNever } from "@agent-harness/client-sdk";
import type { MethodParams, MethodResult } from "@agent-harness/client-sdk";
import { documentNameFrom, mediaTypeFor, AiFileMedium, newId } from "@agent-harness/core/BrowserInput";
import { remapAttachmentIds } from "../editor/AttachmentTokens";

export type FileReceipt = Pick<MethodResult<"files.attach">, "id" | "sha256" | "name" | "mediaType">;
export type MessageInput = MethodParams<"turns.start">["message"];
type CreateSession = (requestKey: string, signal: AbortSignal) => Promise<string>;
type Delivery = { readonly receipts?: Readonly<Record<string, FileReceipt>>; readonly requestKey?: string; readonly message?: MessageInput; readonly createSession?: CreateSession };

export function messageWithFiles(text: string, files: readonly FileReceipt[]): MessageInput {
  if (files.length === 0) return text;
  return { role: "user", content: [
    ...(text === "" ? [] : [{ kind: "text" as const, text }]),
    ...files.map((file) => {
      const medium = mediaTypeFor(file.mediaType).medium;
      return { kind: "file" as const, mediaType: file.mediaType, name: medium === AiFileMedium.Text || medium === AiFileMedium.File ? documentNameFrom(file.name) : file.name, source: { kind: "stored_file" as const, fileId: file.id, sha256: file.sha256 } };
    }),
  ] };
}

type StartParams = MethodParams<"turns.start">;
type StartInput = { readonly sessionId: string; readonly message: MessageInput; readonly references?: Readonly<StartParams["references"]> | undefined; readonly timelineId?: string | null | undefined; readonly settings?: StartParams["settings"] | undefined };

export function startRequest({ sessionId, message, references, timelineId, settings }: StartInput): StartParams {
  return { sessionId, message, expandMentions: true, ...(references === undefined || references.length === 0 ? {} : { references: [...references] }), ...(timelineId === undefined || timelineId === null ? {} : { timelineId }), ...(settings === undefined ? {} : { settings }) };
}

type SteerParams = MethodParams<"turns.steer">;
type SteerResult = MethodResult<"turns.steer">;
const STEERED: SteerResult["request"]["kind"] = "steer";

/** The request of a steer: said to the running turn before its next model call; if no turn can take it, the server sends or queues it as a normal message. */
export function steerRequest(input: StartInput): SteerParams {
  return { ...startRequest(input), mode: "inject", whenIdle: "next_turn" };
}

/** The server did not steer: it queued the message or started a turn with it. Says so; null when it steered. */
export function steerFallbackNotice(result: SteerResult): string | null {
  if (result.request.kind === STEERED) return null;
  return result.queued
    ? "The running turn cannot take a message now. Your message is queued."
    : "No turn was running. Your message was sent as a new turn.";
}

const unknownOutcome = (error: unknown): boolean => error instanceof AgentError && (error.code === WireErrorCode.RequestTimeout || (error.status !== null ? error.status >= 500 || error.status === 408 : [CLIENT_ERROR_CODES.network, CLIENT_ERROR_CODES.aborted, CLIENT_ERROR_CODES.badResponse].some((code) => code === error.code)));


export const SendStep = { Create: "create", Attach: "attach", Start: "start" } as const;
export type SendStep = (typeof SendStep)[keyof typeof SendStep];

export const SendKind = { Idle: "idle", Creating: "creating", Attaching: "attaching", Starting: "starting", Failed: "failed", Uncertain: "uncertain" } as const;
export type SendKind = (typeof SendKind)[keyof typeof SendKind];

export type SendState = { readonly kind: typeof SendKind.Idle } | (Delivery & (
  | { readonly kind: typeof SendKind.Creating }
  | { readonly kind: typeof SendKind.Attaching; readonly sessionId: string; readonly attached: readonly string[] }
  | { readonly kind: typeof SendKind.Starting; readonly sessionId: string; readonly attached: readonly string[] }
  | { readonly kind: typeof SendKind.Failed; readonly step: SendStep; readonly sessionId: string | null; readonly attached: readonly string[]; readonly error: unknown; readonly fileKey?: string | null }
  | { readonly kind: typeof SendKind.Uncertain; readonly step: SendStep; readonly sessionId: string | null; readonly attached: readonly string[]; readonly fileKey: string | null; readonly error: unknown }));

export const IDLE_SEND: SendState = { kind: SendKind.Idle };

export const SendEventType = { Begin: "begin", Created: "created", Attached: "attached", FilesDone: "files_done", MoreFiles: "more_files", Started: "started", Failed: "failed", MessagePrepared: "message_prepared", ResumeUncertain: "resume_uncertain" } as const;
export type SendEvent =
  | { readonly type: typeof SendEventType.Begin; readonly requestKey?: string; readonly createSession?: CreateSession }
  | { readonly type: typeof SendEventType.Created; readonly sessionId: string }
  | { readonly type: typeof SendEventType.Attached; readonly key: string; readonly receipt: FileReceipt }
  | { readonly type: typeof SendEventType.FilesDone }
  | { readonly type: typeof SendEventType.MoreFiles }
  | { readonly type: typeof SendEventType.Started }
  | { readonly type: typeof SendEventType.Failed; readonly error: unknown; readonly fileKey?: string | null }
  | { readonly type: typeof SendEventType.MessagePrepared; readonly message: MessageInput }
  | { readonly type: typeof SendEventType.ResumeUncertain; readonly fileRemoved: boolean };

function failed(state: Delivery & { readonly sessionId?: string | null; readonly attached?: readonly string[] }, step: SendStep, event: Extract<SendEvent, { type: typeof SendEventType.Failed }>): SendState {
  const base = { ...state, step, sessionId: state.sessionId ?? null, attached: state.attached ?? [], error: event.error, fileKey: event.fileKey ?? null };
  return unknownOutcome(event.error) ? { ...base, kind: SendKind.Uncertain, fileKey: event.fileKey ?? null } : { ...base, kind: SendKind.Failed };
}

function resumed(state: Extract<SendState, { readonly kind: typeof SendKind.Failed }>): SendState {
  switch (state.step) {
    case SendStep.Create:
      return { kind: SendKind.Creating, requestKey: state.requestKey, createSession: state.createSession };
    case SendStep.Attach:
      return { ...state, kind: SendKind.Attaching, sessionId: state.sessionId! };
    case SendStep.Start:
      return { ...state, kind: SendKind.Starting, sessionId: state.sessionId! };
    default:
      return assertNever(state.step, "send step");
  }
}

export function reduceSend(state: SendState, event: SendEvent): SendState {
  switch (event.type) {
    case SendEventType.MessagePrepared:
      return state.kind === SendKind.Starting ? { ...state, message: event.message } : state;
    case SendEventType.ResumeUncertain:
      if (state.kind !== SendKind.Uncertain) return state;
      if (state.step === SendStep.Create && state.createSession !== undefined) return { kind: SendKind.Creating, createSession: state.createSession, requestKey: state.requestKey };
      if (state.sessionId === null) return state;
      if (state.step === SendStep.Start) return { ...state, kind: SendKind.Starting, sessionId: state.sessionId };
      return state.step === SendStep.Attach && event.fileRemoved ? { ...state, kind: SendKind.Attaching, sessionId: state.sessionId } : state;
    case SendEventType.Begin:
      switch (state.kind) {
        case SendKind.Idle:
          return { kind: SendKind.Creating, ...(event.requestKey === undefined ? {} : { requestKey: event.requestKey }), ...(event.createSession === undefined ? {} : { createSession: event.createSession }) };
        case SendKind.Failed:
          return resumed(state);
        case SendKind.Creating:
        case SendKind.Attaching:
        case SendKind.Starting:
        case SendKind.Uncertain:
          return state;
        default:
          return assertNever(state, "send state");
      }
    case SendEventType.Created:
      return state.kind === SendKind.Creating ? { ...state, kind: SendKind.Attaching, sessionId: event.sessionId, attached: [] } : state;
    case SendEventType.Attached:
      return state.kind === SendKind.Attaching && !state.attached.includes(event.key) ? { ...state, attached: [...state.attached, event.key], receipts: { ...state.receipts, [event.key]: event.receipt } } : state;
    case SendEventType.FilesDone:
      return state.kind === SendKind.Attaching ? { ...state, kind: SendKind.Starting } : state;
    case SendEventType.MoreFiles:
      return state.kind === SendKind.Starting ? { ...state, kind: SendKind.Attaching } : state;
    case SendEventType.Started:
      return state.kind === SendKind.Starting ? IDLE_SEND : state;
    case SendEventType.Failed:
      switch (state.kind) {
        case SendKind.Creating:
          return failed(state, SendStep.Create, event);
        case SendKind.Attaching:
          return failed(state, SendStep.Attach, event);
        case SendKind.Starting:
          return failed(state, SendStep.Start, event);
        case SendKind.Idle:
        case SendKind.Failed:
        case SendKind.Uncertain:
          return state;
        default:
          return assertNever(state, "send state");
      }
    default:
      return assertNever(event, "send event");
  }
}

export type ReusedFileReceipt = FileReceipt & { readonly bytes?: number };
const fileIds = new WeakMap<object, string>();
const reusedReceipts = new WeakMap<object, ReusedFileReceipt>();
export function fileKey(file: object): string {
  let id = fileIds.get(file);
  if (id === undefined) {
    id = reusedReceipts.get(file)?.id ?? newId();
    fileIds.set(file, id);
  }
  return id;
}

export function reusedSessionFile(receipt: ReusedFileReceipt): File {
  const file = new File([new Uint8Array(1)], receipt.name, { type: receipt.mediaType });
  reusedReceipts.set(file, receipt);
  fileIds.set(file, receipt.id);
  return file;
}

export function copyReusedReceipt(from: object, to: object): void {
  const held = reusedReceipts.get(from);
  if (held !== undefined) reusedReceipts.set(to, held);
  const existingId = fileIds.get(from);
  if (existingId !== undefined && !fileIds.has(to)) fileIds.set(to, existingId);
}

export function reusedReceiptOf(file: object): ReusedFileReceipt | undefined {
  return reusedReceipts.get(file);
}

export type SendCalls<F extends { readonly name: string; readonly size: number; readonly lastModified?: number }> = {
  readonly create: CreateSession;
  readonly attach: (sessionId: string, file: F, signal: AbortSignal) => Promise<FileReceipt>;
  readonly start: (sessionId: string, message: MessageInput, requestKey: string, signal: AbortSignal) => Promise<void>;
};

export type SendStore = { current: SendState; abort?: AbortController; readonly changed?: () => void };

export async function runSend<F extends { readonly name: string; readonly size: number; readonly lastModified?: number }>(store: SendStore, calls: SendCalls<F>, files: readonly F[], text = ""): Promise<string | null> {
  const step = (event: SendEvent): void => {
    store.current = reduceSend(store.current, event);
    store.changed?.();
  };
  const uncertain = store.current;
  if (uncertain.kind === SendKind.Uncertain) {
    step({ type: SendEventType.ResumeUncertain, fileRemoved: !files.some((file) => fileKey(file) === uncertain.fileKey) });
    if (store.current.kind === SendKind.Uncertain) {
      throw new Error("The previous upload or session creation has an unknown outcome. Inspect the session attachments before removing the uncertain file; it will not be uploaded again automatically.");
    }
  }
  const before = store.current;
  if (uncertain.kind !== SendKind.Uncertain) step({ type: SendEventType.Begin, requestKey: newId(), createSession: calls.create });
  if (uncertain.kind !== SendKind.Uncertain && store.current === before && before.kind !== SendKind.Idle && before.kind !== SendKind.Failed) {
    return null;
  }
  let uploading: string | null = null;
  const abort = new AbortController();
  store.abort = abort;
  try {
    if (uncertain.kind !== SendKind.Uncertain && store.current.kind === SendKind.Starting && files.some((file) => !(store.current as { attached: readonly string[] }).attached.includes(fileKey(file)))) {
      step({ type: SendEventType.MoreFiles });
    }
    if (store.current.kind === SendKind.Creating) {
      step({ type: SendEventType.Created, sessionId: await (store.current.createSession ?? calls.create)(store.current.requestKey ?? newId(), abort.signal) });
    }
    if (store.current.kind === SendKind.Attaching) {
      for (const file of files) {
        const state = store.current;
        if (state.kind !== SendKind.Attaching) {
          break;
        }
        const key = fileKey(file);
        if (!state.attached.includes(key)) {
          abort.signal.throwIfAborted();
          const reused = reusedReceiptOf(file);
          if (reused !== undefined) {
            step({ type: SendEventType.Attached, key, receipt: reused });
          } else {
            uploading = key;
            const receipt = await calls.attach(state.sessionId, file, abort.signal);
            step({ type: SendEventType.Attached, key, receipt });
            uploading = null;
          }
        }
      }
      step({ type: SendEventType.FilesDone });
    }
    const starting = store.current;
    if (starting.kind !== SendKind.Starting) {
      return null;
    }
    const idMap = new Map<string, string>();
    const resolvedReceipts = files.map((file) => {
      const key = fileKey(file);
      const receipt = starting.receipts?.[key];
      if (receipt === undefined) throw new Error("An attachment has no upload receipt; the message has not been sent.");
      if (key !== receipt.id) idMap.set(key, receipt.id);
      return receipt;
    });
    const remappedText = remapAttachmentIds(text, idMap);
    const message =
      uncertain.kind === SendKind.Uncertain && uncertain.step === SendStep.Start && uncertain.message !== undefined
        ? uncertain.message
        : messageWithFiles(remappedText, resolvedReceipts);
    step({ type: SendEventType.MessagePrepared, message });
    abort.signal.throwIfAborted();
    await calls.start(starting.sessionId, message, starting.requestKey ?? newId(), abort.signal);
    step({ type: SendEventType.Started });
    return starting.sessionId;
  } catch (error) {
    step({ type: SendEventType.Failed, error, fileKey: uploading });
    if (store.current.kind === SendKind.Uncertain) {
      const message = store.current.step === SendStep.Create ? "The session creation acknowledgement was lost. Retry uses the original project and creation key." : store.current.step === SendStep.Start ? "The send acknowledgement was lost. Retry checks the same message using its original request key; newer draft input is retained." : "The upload has an unknown outcome. Inspect the session attachments before removing the uncertain file; it will not be uploaded again automatically.";
      throw new Error(message, { cause: error });
    }
    throw error;
  } finally {
    if (store.abort === abort) delete store.abort;
  }
}
