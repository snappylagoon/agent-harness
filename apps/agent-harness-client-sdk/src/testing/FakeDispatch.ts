import { METHODS, fromWire, toWire } from "@agent-harness/protocol";
import type { MethodDef, MethodName } from "@agent-harness/protocol";

import { numericCursor } from "../Client";
import type { DownloadParts } from "../Client";
import { createLocalClient } from "../Local";
import type { Dispatch, DispatchRequest, LocalClientOptions, LocalSubscribe, LocalSubscribeRequest } from "../Local";
import type { AgentClient, MethodParams, RawNotification } from "../Types";

// An in-memory stand-in for the server, so the CLI and the UI can be built and tested with no server, no network and no model.
// You script what each method answers; the helper speaks the dispatch contract (wire spelling, error envelopes) and the client
// does the rest, so a script is written in the SDK's own camelCase.

/** An error the fake answers with: `fail("session_not_found", "No such session")`. */
export class Failure {
  constructor(
    readonly code: string,
    readonly message: string,
    readonly details: Record<string, unknown> | null,
  ) {}
}

export const fail = (code: string, message = code, details: Record<string, unknown> | null = null): Failure => new Failure(code, message, details);

// The answers are loosely typed: a UI mock writes only the fields it shows. `validate: true` checks each against the method's result schema.
type Answer<M extends MethodName> = Failure | Record<string, unknown> | readonly unknown[] | DownloadParts;

/** What a method answers: a value, a `fail(...)`, or a function of the params (camelCase) and the raw request. */
export type Scripted<M extends MethodName> = Answer<M> | ((params: MethodParams<M>, request: DispatchRequest) => Answer<M> | Promise<Answer<M>>);

export type Script = { readonly [M in MethodName]?: Scripted<M> };

/** The notifications of a subscription, or a function of its params that gives them; `cursor` is the feed's `seq` as a string. */
export type ScriptedStream<M extends MethodName> =
  | readonly { readonly cursor: string; readonly event: Record<string, unknown> }[]
  | ((params: MethodParams<M>, request: LocalSubscribeRequest) => AsyncIterable<RawNotification>);

export type StreamScript = { readonly [M in MethodName]?: ScriptedStream<M> };

export type FakeLocal = {
  readonly client: AgentClient;
  readonly dispatch: Dispatch;
  readonly subscribe: LocalSubscribe;
  /** Every request the fake saw, in order. */
  readonly calls: DispatchRequest[];
};

/** A dispatch and a subscribe over scripts, and the local client built on them. A method with no script answers `not_scripted`. */
export function createFakeLocal(script: Script, streams: StreamScript = {}, options: LocalClientOptions & { readonly validate?: boolean } = {}): FakeLocal {
  const calls: DispatchRequest[] = [];
  const dispatch: Dispatch = async (request) => {
    calls.push(request);
    const def = (METHODS as Record<string, MethodDef>)[request.method];
    const entry = (script as Record<string, unknown>)[request.method];
    if (def === undefined || entry === undefined) {
      return { ok: false, error: { code: "not_scripted", message: `The fake has no answer for ${request.method}`, details: null } };
    }
    const answer = typeof entry === "function" ? await (entry as (params: unknown, request: DispatchRequest) => unknown)(fromWire(def.params, request.params), request) : entry;
    if (answer instanceof Failure) {
      return { ok: false, error: { code: answer.code, message: answer.message, details: answer.details } };
    }
    if (def.rest?.response === "binary" || def.rest?.response === "ndjson") {
      return answer;
    }
    const wire = toWire(def.result, answer);
    const checked = options.validate === true ? def.result.safeParse(wire) : null;
    if (checked !== null && !checked.success) {
      return { ok: false, error: { code: "script_invalid", message: `The scripted answer for ${request.method} does not match its result schema`, details: { issues: checked.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) } } };
    }
    return wire;
  };
  const subscribe: LocalSubscribe = (request) => {
    const def = (METHODS as Record<string, MethodDef>)[request.method];
    const entry = (streams as Record<string, unknown>)[request.method];
    if (def === undefined || entry === undefined) {
      throw { code: "not_scripted", message: `The fake has no stream for ${request.method}`, details: null };
    }
    if (typeof entry === "function") {
      return (entry as (params: unknown, request: LocalSubscribeRequest) => AsyncIterable<RawNotification>)(fromWire(def.params, request.params), request);
    }
    const after = numericCursor(typeof request.params.after === "string" ? request.params.after : null);
    const notifications = (entry as readonly RawNotification[]).filter((item) => {
      const cursor = numericCursor(item.cursor);
      return after === null || cursor === null || cursor > after;
    });
    return (async function* replay() {
      for (const item of notifications) {
        yield { cursor: item.cursor, event: def.stream === undefined ? item.event : toWire(def.stream.event, item.event) };
      }
    })();
  };
  return { client: createLocalClient(dispatch, { ...options, subscribe }), dispatch, subscribe, calls };
}
