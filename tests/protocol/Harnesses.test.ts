import { expect, test } from "bun:test";

import { HARNESS_AVAILABILITIES, HARNESS_IDS, HarnessAvailability, HarnessId } from "@agent-harness/core/Harnesses";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { Scope } from "@agent-harness/protocol/Scopes";
import * as wire from "@agent-harness/protocol/wire/Harnesses";

test.each([
  ["ids", wire.HARNESS_IDS, HarnessId, HARNESS_IDS],
  ["availabilities", wire.HARNESS_AVAILABILITIES, HarnessAvailability, HARNESS_AVAILABILITIES],
])("the wire's %s are the core's", (_name, onWire, table, list) => {
  expect([...onWire].sort()).toEqual(Object.values(table).sort());
  expect([...list].sort()).toEqual(Object.values(table).sort());
});

test("harnesses.status is a safe read of any caller on REST and the socket", () => {
  const method = METHOD_LIST.find((one) => one.method === "harnesses.status")!;
  expect([method.transport, method.scope, method.rest?.verb, method.rest?.route]).toEqual(["rest+ws", Scope.Any, "GET", "/api/v1/harness/harnesses"]);
});

test("harnesses.models is a safe read of any caller on REST and the socket, and its sources are the descriptor and acp", () => {
  const method = METHOD_LIST.find((one) => one.method === "harnesses.models")!;
  expect([method.transport, method.scope, method.rest?.verb, method.rest?.route]).toEqual(["rest+ws", Scope.Any, "GET", "/api/v1/harness/harnesses/models"]);
  expect([...wire.HARNESS_MODEL_SOURCES]).toEqual(["descriptor", "acp"]);
});
