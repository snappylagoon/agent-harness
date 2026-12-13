import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { freePort } from "./support/Ports";
import { descendantsOf, waitFor } from "./support/Process";

describe("descendantsOf", () => {
  const all = [
    { id: 1, parent: 0, name: `${HARNESS_NAME}-app.exe` },
    { id: 2, parent: 1, name: "msedgewebview2.exe" },
    { id: 3, parent: 2, name: "msedgewebview2.exe" },
    { id: 4, parent: 1, name: `${HARNESS_NAME}-api.exe` },
    { id: 5, parent: 1, name: "notepad.exe" },
    { id: 6, parent: 99, name: "msedgewebview2.exe" },
  ];

  test("returns the app's webview and sidecar processes at any depth, not other processes or other trees", () => {
    expect(descendantsOf(all, [1]).map((one) => one.id).sort()).toEqual([2, 3, 4]);
  });
});

describe("waitFor", () => {
  test("returns the value once the condition is true", async () => {
    let calls = 0;
    expect(await waitFor(() => (++calls >= 3 ? "ok" : ""), 2000, "three calls", 5)).toBe("ok");
  });

  test("prints and throws STALE with the label on timeout", async () => {
    await expect(waitFor(() => false, 60, "never true", 5)).rejects.toThrow("STALE: never true");
  });
});

test("freePort gives a usable port", async () => {
  expect(await freePort()).toBeGreaterThan(1023);
});
