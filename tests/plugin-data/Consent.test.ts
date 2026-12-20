import { describe, expect, test } from "bun:test";

import { needsAsk } from "@agent-harness/plugin-data";
import type { ConsentAction, ConsentInitiator } from "@agent-harness/plugin-data";


const actions: readonly ConsentAction[] = ["create_collection", "create_reaction", "purge"];
const cases = actions.flatMap((action) =>
  (["person", "unattended"] as readonly ConsentInitiator[]).flatMap((initiator) =>
    [false, true].map((alreadyGranted) => ({ action, initiator, alreadyGranted, ask: initiator === "person" && !alreadyGranted })),
  ),
);

describe("needsAsk", () => {
  test.each(cases)("$action by $initiator, granted $alreadyGranted: ask $ask", ({ action, initiator, alreadyGranted, ask }) => {
    expect(needsAsk({ action, initiator, alreadyGranted })).toBe(ask);
  });
});
