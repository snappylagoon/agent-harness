import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { META_PATH, WHOAMI_PATH } from "../wire/Prefixes";
import { Caller, Features, HostDescription } from "../wire/Views";

const none = z.strictObject({});

export const meta = methodsOf([
  defineMethod({
    method: "meta.health",
    transport: "rest",
    rest: { verb: "GET", route: "/healthz", status: 200 },
    summary: "Liveness only: answers before and while the host starts, without a token",
    params: none,
    result: z.object({ status: z.literal("ok"), version: z.string(), build_id: z.string() }),
    errors: ["shutting_down"],
    scope: Scope.Public,
    host: "SERVER",
    hostStatus: "SERVER",
    idempotent: true,
  }),
  defineMethod({
    method: "meta.info",
    transport: "rest",
    rest: { verb: "GET", route: META_PATH, status: 200 },
    summary: "Protocol range, server version, features, the host description and the doctor summary",
    params: none,
    result: z.object({
      protocol: z.object({ min: z.number().int(), max: z.number().int() }),
      server_version: z.string(),
      build_id: z.string(),
      features: Features,
      describe: HostDescription,
      doctor: z.object({ warnings: z.array(z.string()), missing: z.array(z.string()) }),
    }),
    errors: [],
    scope: Scope.Any,
    host: "describe",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
  defineMethod({
    method: "meta.whoami",
    transport: "rest",
    rest: { verb: "GET", route: WHOAMI_PATH, status: 200 },
    summary: "What the token resolved to: the caller and the tenant",
    params: none,
    result: z.object({ caller: Caller, tenant: z.string() }),
    errors: ["unauthenticated"],
    scope: Scope.Any,
    host: "SERVER",
    hostStatus: "SERVER",
    idempotent: true,
  }),
]);
