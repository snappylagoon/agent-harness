import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SessionEventKind } from "@agent-harness/sessions/Events";
import { routeParams } from "@agent-harness/protocol/Method";
import { sseRoutes } from "@agent-harness/protocol/Sse";
import { METHOD_LIST, METHODS, DOMAINS } from "@agent-harness/protocol/methods/index";
import { Scope, SCOPE_TABLE } from "@agent-harness/protocol/Scopes";
import { HARNESS_PREFIX } from "@agent-harness/protocol/wire/Prefixes";
import { AI_ERROR_CODES, ERROR_TABLE, WireErrorCode, responseStatusOf } from "@agent-harness/protocol/wire/Errors";
import { FEED_KINDS, HOOK_EVENT_KINDS, LOOP_EVENTS, SESSION_EVENTS } from "@agent-harness/protocol/ws/Feed";

import { contractRows, declaredParams, documentedAiErrorCodes, errorRows, feedRows, mentionedParams, routingRows } from "./Catalogue";

// The registry against docs/specs/PROTOCOL_CATALOGUE.md. The document is the reference: when they disagree the code is wrong
// unless the document is shown wrong against the code (the AiErrorCode and hook cases below).

const routing = routingRows();
const contract = contractRows();
const byName = <T extends { method: string }>(rows: T[]): Map<string, T> => new Map(rows.map((row) => [row.method, row]));
const documented = byName(routing);
const contracts = byName(contract);
/** An Errors cell that says "as `sessions.regenerate`" has that method's errors. */
const errorsOf = (method: string): string[] => {
  if (method === "turns.feedback.edit") {
    // The cell says "as rate, minus the new-rating rules": a rating that is new is only for an ended turn, a collecting type and an assistant message.
    return errorsOf("turns.feedback.rate").filter((code) => !["turn_not_terminal", "feedback_not_collected", "message_not_rateable"].includes(code));
  }
  return contracts.get(method)!.errors.flatMap((token) => (contracts.has(token) ? errorsOf(token) : [token]));
};
const paramsOf =(method: string): string[] => {
  const shape = (METHODS as Record<string, { params: { shape?: Record<string, unknown> } }>)[method]!.params.shape ?? {};
  return Object.keys(shape);
};

describe("the methods", () => {
  test("every method of the document is in the registry and the other way round: 309", () => {
    expect([...documented.keys()].sort()).toEqual(METHOD_LIST.map((method) => method.method).sort());
    expect(METHOD_LIST).toHaveLength(309);
    expect(routing).toHaveLength(309);
    expect(contract).toHaveLength(309);
  });

  test("a registry key is the method's own name, and every domain holds the methods of its file", () => {
    for (const [key, method] of Object.entries(METHODS)) {
      expect(method.method as string).toBe(key);
    }
    expect(Object.values(DOMAINS).reduce((sum, domain) => sum + Object.keys(domain).length, 0)).toBe(309);
  });

  test("transports: 257 rest, 16 ws, 36 rest+ws, each as the document says", () => {
    const count = (transport: string): number => METHOD_LIST.filter((method) => method.transport === transport).length;
    expect([count("rest"), count("ws"), count("rest+ws")]).toEqual([257, 16, 36]);
    for (const method of METHOD_LIST) {
      expect(documented.get(method.method)!.transport).toBe(method.transport);
    }
  });

  test("a ws method has no REST route, every other method has one", () => {
    for (const method of METHOD_LIST) {
      expect(method.rest === undefined).toBe(method.transport === "ws");
    }
  });

  test("the host column: the status, and the host method name where there is one", () => {
    for (const method of METHOD_LIST) {
      const row = documented.get(method.method)!;
      expect(row.status).toBe(method.hostStatus);
      if (method.hostStatus === "EXISTS" || method.hostStatus === "EXTEND") {
        expect(row.host).toContain(`\`${method.host}`);
      } else {
        expect(method.host).toBe(method.hostStatus === "NEW" ? "NEW" : "SERVER");
      }
    }
  });

  test("every REST route of the document is the method's, with its verb", () => {
    for (const method of METHOD_LIST.filter((entry) => entry.rest !== undefined)) {
      const row = documented.get(method.method)!;
      const own = [method.rest!, ...(method.rest!.alt ?? [])].map((route) => `${route.verb} ${route.route}`);
      for (const route of row.routes) {
        expect(own).toContain(`${route.verb} ${route.route}`);
      }
      if (row.routes.length === 0) {
        expect(row.verbOnly).toBe(method.rest!.verb);
      }
    }
  });

  test("a route is unique per verb, and its placeholders are params of the method", () => {
    const seen = new Set<string>();
    for (const method of METHOD_LIST.filter((entry) => entry.rest !== undefined)) {
      for (const route of [method.rest!, ...(method.rest!.alt ?? [])]) {
        const key = `${route.verb} ${route.route}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
        for (const name of routeParams(route.route)) {
          expect(paramsOf(method.method)).toContain(name);
        }
      }
    }
  });

  test("every stream method has its own SSE route: under the prefix, unique, and none of a REST route", () => {
    const shape = (route: string): string => route.replace(/\{[a-z_]+\}/g, "{}");
    const rest = new Set(METHOD_LIST.flatMap((method) => (method.rest === undefined ? [] : [method.rest, ...(method.rest.alt ?? [])])).map((route) => shape(route.route)));
    const routes = sseRoutes();
    expect(routes).toHaveLength(METHOD_LIST.filter((method) => method.stream !== undefined).length);
    const seen = new Set<string>();
    for (const { method, route, ticketRoute } of routes) {
      expect(route.startsWith(HARNESS_PREFIX + "/")).toBe(true);
      expect(ticketRoute).toBe(route + "/ticket");
      expect(rest.has(shape(route)) || rest.has(shape(ticketRoute))).toBe(false);
      expect(seen.has(shape(route))).toBe(false);
      seen.add(shape(route));
      for (const name of routeParams(route)) {
        expect(paramsOf(method.method)).toContain(name);
      }
    }
  });

  test("the method's params are the fields its Params cell lists, and the cell lists no other", () => {
    for (const method of METHOD_LIST) {
      const row = contracts.get(method.method)!;
      const cells = [row.params, ...[...row.params.matchAll(/`([a-z_]+\.[a-z_.]+)`/g)].map((match) => contracts.get(match[1]!)?.params ?? "")];
      const mentioned = new Set(cells.flatMap((cell) => [...mentionedParams(cell)]));
      const declared = new Set(declaredParams(row.params));
      const own = paramsOf(method.method);
      const path = new Set([...(method.rest ? [method.rest, ...(method.rest.alt ?? [])] : [])].flatMap((route) => routeParams(route.route)));
      // Nothing invented: every param that is not a path segment is named in the document.
      // `session_id` is the rule of section 4 ("every method that acts on a session takes `session_id`"), stated in the cell of a ws method's table.
      expect(own.filter((name) => !path.has(name) && !mentioned.has(name) && name !== "session_id")).toEqual([]);
      // Nothing left out: every field the cell declares is a param (the `Range` header and the like are not snake_case words).
      expect([...declared].filter((name) => !own.includes(name))).toEqual([]);
    }
  });

  test("the errors of a method are the codes its Errors cell lists, and each is in the error table", () => {
    for (const method of METHOD_LIST) {
      expect([...method.errors].sort()).toEqual([...new Set(errorsOf(method.method))].sort());
      for (const code of method.errors) {
        expect(ERROR_TABLE[code]).toBeDefined();
      }
    }
  });

  test("every method has a scope of the scope table", () => {
    const known = new Set<string>(Object.values(Scope));
    expect(new Set<string>(SCOPE_TABLE.map((row) => row.scope))).toEqual(known);
    for (const method of METHOD_LIST) {
      expect(known.has(method.scope)).toBe(true);
    }
  });
});

describe("the version history methods", () => {
  test.each(["versions.keys", "versions.list", "versions.get", "versions.diff", "versions.restore", "versions.purge", "skills.put"])("%s is a tenant admin's", (name) => {
    expect((METHODS as Record<string, { scope: string }>)[name]!.scope).toBe(Scope.ConfigAdmin);
  });

  test("every versions.* method is in the ConfigAdmin row of the scope table", () => {
    const row = SCOPE_TABLE.find((entry) => entry.scope === Scope.ConfigAdmin)!;
    expect(row.methods).toContain("versions.*");
    expect(METHOD_LIST.filter((method) => method.method.startsWith("versions.") && method.scope !== Scope.ConfigAdmin)).toEqual([]);
  });
});

describe("the error table", () => {
  test("every code of sections 1.7 A and B has the status the document gives", () => {
    const rows = errorRows().filter((row) => row.status !== null);
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) {
      for (const code of row.codes) {
        expect({ code, status: ERROR_TABLE[code]?.status }).toEqual({ code, status: row.status });
      }
    }
  });

  test("the AiErrorCode list is the core's: the document's 62 plus the codes added since", () => {
    expect([...AI_ERROR_CODES].sort()).toEqual(Object.values(AiErrorCode).sort());
    const documentedCodes = documentedAiErrorCodes();
    expect(documentedCodes).toHaveLength(62);
    expect(documentedCodes.filter((code) => !AI_ERROR_CODES.includes(code as never))).toEqual([]);
  });
});

describe("the wire error codes", () => {
  test.each(Object.values(WireErrorCode))("%s is a row of the error table", (code) => {
    expect(ERROR_TABLE[code]?.code).toBe(code);
  });

  test.each([
    ["a known code", WireErrorCode.InvalidParams, 400],
    ["a lookup code", WireErrorCode.UnknownSetting, 422],
    ["a turn code (data, never a status)", AiErrorCode.BudgetSpent, 500],
    ["a code the table does not know", "no_such_code", 500],
  ])("%s has the response status %p", (_name, code, status) => {
    expect(responseStatusOf(code)).toBe(status);
  });
});

describe("the feed", () => {
  const rows = feedRows();
  const own = (specs: typeof LOOP_EVENTS) => specs.map((spec) => ({ kind: spec.kind, cls: spec.cls, fields: [...spec.fields].sort() }));
  const documentedRows = (list: { kind: string; cls: string; fields: string[] }[]) => list.map((row) => ({ ...row, fields: [...row.fields].sort() }));

  test("the 45 loop events with their class and payload fields", () => {
    expect(rows.loop).toHaveLength(45);
    expect(own(LOOP_EVENTS)).toEqual(documentedRows(rows.loop) as never);
  });

  test("the 14 session events with their payload fields", () => {
    expect(rows.session).toHaveLength(14);
    expect(own(SESSION_EVENTS)).toEqual(documentedRows(rows.session) as never);
  });

  test("the 3 markers", () => {
    expect(rows.markers.map((row) => row.kind)).toEqual([...FEED_KINDS.marker]);
  });

  test("the kinds of the code: the loop's 45 and the 3 hook events the document lacks; the 14 session events", () => {
    expect(Object.values(AiAgentEventKind).sort() as string[]).toEqual([...LOOP_EVENTS.map((spec) => spec.kind), ...HOOK_EVENT_KINDS].sort());
    expect(Object.values(SessionEventKind).sort() as string[]).toEqual(SESSION_EVENTS.map((spec) => spec.kind).sort());
  });
});
