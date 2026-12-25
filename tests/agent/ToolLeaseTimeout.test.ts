import { describe, expect, test } from "bun:test";

import { AiToolErrorKind, aiToolErrorForModel } from "@agent-harness/agent/tools/Contract";
import type { AiToolInvocation, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { invokeSafely } from "@agent-harness/agent/tools/Execution";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

function leaseTimeout(): Error {
  const error = new Error("waited 5000 ms for the connection");
  error.name = "LeaseTimeoutError";
  return error;
}

async function failureOf(thrown: unknown) {
  const runtime = {
    tools: async () => [],
    invoke: async () => {
      throw thrown;
    },
  } as IAiToolRuntime;
  const outcome = await invokeSafely(runtime, { tool: "lookup" } as AiToolInvocation);
  if (outcome.kind !== "failed") throw new Error("expected a failed outcome");
  return outcome.error;
}

describe("a thrown tool error becomes a failed outcome", () => {
  const cases = [
    { name: "a lease timeout", thrown: leaseTimeout(), kind: AiToolErrorKind.Timeout, code: AiErrorCode.DatabaseBusy, retryable: true },
    {
      name: "a lease timeout as a cause",
      thrown: new Error("wrapped", { cause: leaseTimeout() }),
      kind: AiToolErrorKind.Timeout,
      code: AiErrorCode.DatabaseBusy,
      retryable: true,
    },
    { name: "a plain error", thrown: new Error("boom"), kind: AiToolErrorKind.Target, code: "runtime_raised", retryable: false },
  ];
  test.each(cases)("$name", async ({ thrown, kind, code, retryable }) => {
    const error = await failureOf(thrown);
    expect([error.kind, error.code, error.retryable]).toEqual([kind, code, retryable]);
  });

  test("the model reads that the database was busy", async () => {
    expect(aiToolErrorForModel(await failureOf(leaseTimeout()))).toBe(
      "timeout error (database_busy): the database was busy: try this tool call again",
    );
  });
});
