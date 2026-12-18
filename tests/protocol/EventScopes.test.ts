import { describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { EVENT_TYPE_SCOPES, Scope, eventTypeScope } from "@agent-harness/protocol";

import { requireEventScopes } from "../../apps/agent-harness-api/src/EventsStream";

const caller = (scopes: string[]) => ({ caller: { scopes } }) as unknown as Parameters<typeof requireEventScopes>[0];

describe("event type scopes", () => {
  test("every audit event type has an explicit row (never the events:read fallback)", () => {
    const audit = Object.entries(EventType).filter(([name, value]) => /audit/i.test(name) || /audit/i.test(value));
    expect(audit.length).toBeGreaterThan(0);
    for (const [, value] of audit) {
      expect(EVENT_TYPE_SCOPES.some((row) => row.pattern === value || (row.pattern.endsWith(".*") && value.startsWith(row.pattern.slice(0, -1))))).toBe(true);
    }
  });

  test.each([
    [EventType.PluginAudit, Scope.ConfigAdmin, [Scope.EventsRead], false],
    [EventType.PluginAudit, Scope.ConfigAdmin, [Scope.EventsRead, Scope.ConfigAdmin], true],
    [EventType.PluginAudit, Scope.ConfigAdmin, ["*"], true],
    [EventType.SessionCreated, Scope.SessionsRead, [Scope.EventsRead], false],
  ])("%s needs %s: token %j allowed=%p", (type, scope, held, allowed) => {
    expect(eventTypeScope(type)).toBe(scope);
    const run = () => requireEventScopes(caller(held as string[]), [type]);
    if (allowed) {
      expect(run).not.toThrow();
    } else {
      expect(run).toThrow();
    }
  });
});
