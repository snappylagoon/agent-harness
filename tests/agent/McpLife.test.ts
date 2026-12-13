import { describe, expect, test } from "bun:test";

import { MCP_CLOSED, McpLifeEventKind as E, McpLifeKind as K, mcpLifeNext } from "@agent-harness/agent/tools/McpLife";
import type { McpLife, McpLifeEvent } from "@agent-harness/agent/tools/McpLife";
import type { IAiMcpSession } from "@agent-harness/agent/tools/Transports";

const session = { client: {}, close: async () => undefined } as unknown as IAiMcpSession;
const attempt = Promise.resolve(session);
const closed = (refs: number): McpLife => ({ kind: K.Closed, refs });
const opening = (refs: number): McpLife => ({ kind: K.Opening, refs, attempt });
const open = (refs: number): McpLife => ({ kind: K.Open, refs, session });

describe("mcpLifeNext", () => {
  const table: readonly { from: McpLife; event: McpLifeEvent; to: McpLife; closes: boolean }[] = [
    { from: closed(0), event: { kind: E.Retain }, to: closed(1), closes: false },
    { from: closed(1), event: { kind: E.Started, attempt }, to: opening(1), closes: false },
    { from: opening(1), event: { kind: E.Succeeded, attempt, session }, to: open(1), closes: false },
    { from: opening(2), event: { kind: E.Failed, attempt }, to: closed(2), closes: false },
    { from: closed(2), event: { kind: E.Unretain }, to: closed(1), closes: false },
    { from: closed(0), event: { kind: E.Unretain }, to: closed(0), closes: false },
    { from: closed(0), event: { kind: E.Release }, to: closed(0), closes: false },
    { from: open(2), event: { kind: E.Release }, to: open(1), closes: false },
    { from: open(1), event: { kind: E.Release }, to: MCP_CLOSED, closes: true },
    { from: open(0), event: { kind: E.Release }, to: MCP_CLOSED, closes: true },
    { from: open(2), event: { kind: E.Lost }, to: closed(2), closes: true },
    { from: opening(0), event: { kind: E.Release }, to: opening(0), closes: false },
    { from: closed(0), event: { kind: E.Succeeded, attempt, session }, to: closed(0), closes: true },
  ];
  for (const { from, event, to, closes } of table) {
    test(`${from.kind}(${from.refs}) on ${event.kind} -> ${to.kind}(${to.refs})${closes ? ", closes the session" : ""}`, () => {
      const step = mcpLifeNext(from, event);
      expect(step.life.kind).toBe(to.kind);
      expect(step.life.refs).toBe(to.refs);
      expect(step.close !== null).toBe(closes);
    });
  }
});
