import { z } from "zod";

import { METHOD_LIST } from "../methods/index";
import { WS_PATH } from "../wire/Prefixes";
import { WS_SUBPROTOCOL, PROTOCOL_VERSION } from "../wire/Version";
import {
  AuthError,
  AuthHello,
  AuthOk,
  ClientFrame,
  Cancel,
  Closed,
  Control,
  FeedNotification,
  Goodbye,
  Ping,
  Pong,
  ServerFrame,
  SubscriptionResult,
  Unsubscribe,
  Unsubscribed,
  WsError,
  WsFrame,
  WsNotification,
  WsRequest,
  WsResult,
} from "../ws/Messages";
import { FEED_KINDS, FeedEnd, FeedGap, FeedLine, TraceDropped } from "../ws/Feed";
import { ErrorBody } from "../wire/Envelope";


export type JsonSchema = Record<string, unknown>;

const SAFE_INT_BOUNDS = new Set([-9007199254740991, 9007199254740991]);

function clean(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(clean);
  }
  if (typeof node === "object" && node !== null) {
    const out: JsonSchema = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "$schema" || ((key === "minimum" || key === "maximum") && typeof value === "number" && SAFE_INT_BOUNDS.has(value))) {
        continue;
      }
      out[key] = clean(value);
    }
    return out;
  }
  return node;
}

function rebase(node: unknown, base: string): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => rebase(item, base));
  }
  if (typeof node === "object" && node !== null) {
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        key === "$ref" && typeof value === "string" ? value.replace("#/$defs/", base) : rebase(value, base),
      ]),
    );
  }
  return node;
}

export type Converted = { readonly schema: JsonSchema; readonly defs: Record<string, JsonSchema> };

export function convert(schema: z.ZodType, io: "input" | "output", base = "#/$defs/"): Converted {
  const raw = clean(z.toJSONSchema(schema, { io })) as JsonSchema;
  const { $defs, ...rest } = raw as { $defs?: Record<string, JsonSchema> } & JsonSchema;
  return {
    schema: rebase(rest, base) as JsonSchema,
    defs: Object.fromEntries(Object.entries($defs ?? {}).map(([id, def]) => [id, rebase(def, base) as JsonSchema])),
  };
}

export function mergeDefs(into: Record<string, JsonSchema>, defs: Record<string, JsonSchema>): void {
  for (const [id, def] of Object.entries(defs)) {
    into[id] ??= def;
  }
}

const BUNDLE: readonly (readonly [name: string, schema: z.ZodType, io: "input" | "output"])[] = [
  ["WsFrame", WsFrame, "input"],
  ["ClientFrame", ClientFrame, "input"],
  ["Cancel", Cancel, "input"],
  ["ServerFrame", ServerFrame, "input"],
  ["WsRequest", WsRequest, "input"],
  ["WsResult", WsResult, "input"],
  ["WsError", WsError, "input"],
  ["WsNotification", WsNotification, "input"],
  ["FeedNotification", FeedNotification, "input"],
  ["Control", Control, "input"],
  ["AuthHello", AuthHello, "input"],
  ["AuthOk", AuthOk, "input"],
  ["AuthError", AuthError, "input"],
  ["Ping", Ping, "input"],
  ["Pong", Pong, "input"],
  ["Unsubscribe", Unsubscribe, "input"],
  ["Unsubscribed", Unsubscribed, "input"],
  ["Closed", Closed, "input"],
  ["Goodbye", Goodbye, "input"],
  ["ErrorBody", ErrorBody, "input"],
  ["SubscriptionResult", SubscriptionResult, "input"],
  ["FeedLine", FeedLine, "input"],
  ["FeedGap", FeedGap, "input"],
  ["FeedEnd", FeedEnd, "input"],
  ["TraceDropped", TraceDropped, "input"],
];

export function toJsonSchemaBundle(): JsonSchema {
  const defs: Record<string, JsonSchema> = {};
  const named: Record<string, JsonSchema> = {};
  for (const [name, schema, io] of BUNDLE) {
    const converted = convert(schema, io);
    named[name] = converted.schema;
    mergeDefs(defs, converted.defs);
  }
  const methods: Record<string, JsonSchema> = {};
  for (const method of METHOD_LIST.filter((entry) => entry.transport !== "rest")) {
    const pieces: Record<string, string> = {};
    const add = (suffix: string, schema: z.ZodType, io: "input" | "output"): void => {
      const converted = convert(schema, io);
      const name = `${method.method}.${suffix}`;
      named[name] = converted.schema;
      mergeDefs(defs, converted.defs);
      pieces[suffix] = name;
    };
    add("params", method.params, "input");
    add("result", method.result, "output");
    if (method.stream !== undefined) {
      add("event", method.stream.event, "output");
    }
    methods[method.method] = { transport: method.transport, scope: method.scope, ...pieces };
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "agent-harness WebSocket protocol",
    description: `Frames of ${WS_PATH} (subprotocol ${WS_SUBPROTOCOL}, protocol version ${PROTOCOL_VERSION}) and the feed events. Generated from packages/protocol: do not edit.`,
    $ref: "#/$defs/WsFrame",
    "x-feed-kinds": FEED_KINDS,
    "x-methods": methods,
    $defs: { ...defs, ...named },
  };
}
