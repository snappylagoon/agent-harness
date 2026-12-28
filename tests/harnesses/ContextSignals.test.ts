import { describe, expect, test } from "bun:test";

import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/ClaudeCode";
import { PiBinding } from "@agent-harness/harnesses/bindings/Pi";

const claude = new ClaudeCodeBinding();
const pi = new PiBinding();
const status = (fields: object) => ({ type: "system", subtype: "status", ...fields });

describe("context signals of the CLI bindings", () => {
  test.each([
    ["Claude starts", claude, status({ status: "compacting" }), [{ kind: "compacting" }]],
    ["Claude fails", claude, status({ status: null, compact_result: "failed" }), [{ kind: "compaction_failed" }]],
    ["Claude has another status", claude, status({ status: null }), []],
    ["Pi starts", pi, { type: "compaction_start" }, [{ kind: "compacting" }]],
    ["Pi ends", pi, { type: "compaction_end", result: { tokensBefore: 90 } }, [{ kind: "compacted", before: 90 }]],
    ["Pi aborts", pi, { type: "compaction_end", aborted: true }, [{ kind: "compaction_failed" }]],
  ])("%s", (_, binding, row, updates) => {
    expect(binding.parse(JSON.stringify(row))).toEqual(updates.map((update) => ({ type: "runtime", update })) as never);
  });

  test("a finished Pi message reports the tokens in context", () => {
    const message = { role: "assistant", usage: { input: 10, output: 5, cacheRead: 80, cacheWrite: 5 } };
    const events = pi.parse(JSON.stringify({ type: "message_end", message }));
    expect(events[0]).toEqual({ type: "runtime", update: { kind: "usage", used: 100, window: null } });
  });
});
