import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { describe, expect, test } from "bun:test";

import { parseActiveSidecar, planBinarySwitch, planRollback, prevPath, serializeActiveSidecar, versionedSidecarName, versionedSidecarPath } from "@agent-harness/app/sidecar/Binaries";

const WIN = "x86_64-pc-windows-msvc";
const LINUX = "x86_64-unknown-linux-gnu";
const A = `C:/d/binaries/${HARNESS_NAME}-api-aaaaaaa.exe`;
const B = `C:/d/binaries/${HARNESS_NAME}-api-bbbbbbb.exe`;

describe("versioned names", () => {
  test.each([
    ["abc1234", WIN, `${HARNESS_NAME}-api-abc1234.exe`],
    ["abc1234", LINUX, `${HARNESS_NAME}-api-abc1234`],
  ])("name %s %s", (sha, triple, name) => {
    expect(versionedSidecarName(sha, triple)).toBe(name);
  });

  test("path uses forward slashes", () => {
    expect(versionedSidecarPath("C:\\Users\\me\\data\\", "abc1234", WIN)).toBe(`C:/Users/me/data/binaries/${HARNESS_NAME}-api-abc1234.exe`);
  });

  test.each(["../x", "", "ABC1234", "abc12", "abc/1234", "g".repeat(8), "a".repeat(41)])("rejects %j", (sha) => {
    expect(() => versionedSidecarName(sha, WIN)).toThrow();
  });
});

describe("planBinarySwitch", () => {
  test("first install only activates", () => {
    expect(planBinarySwitch({ current: null, next: A, existing: [] })).toEqual([{ op: "activate", pointer: { path: A, prevPath: null } }]);
  });

  test("second install keeps the current as .prev", () => {
    expect(planBinarySwitch({ current: A, next: B, existing: [] })).toEqual([
      { op: "keep_prev", from: A, to: prevPath(A), replaces: false },
      { op: "activate", pointer: { path: B, prevPath: prevPath(A) } },
    ]);
  });

  test("an older .prev is replaced", () => {
    const [keep] = planBinarySwitch({ current: A, next: B, existing: [prevPath(A)] });
    expect(keep).toMatchObject({ op: "keep_prev", replaces: true });
  });

  test("the same build twice is a no-op", () => {
    expect(planBinarySwitch({ current: A, next: A, existing: [A] })).toEqual([]);
  });

  test("the running file is never a write target", () => {
    for (const step of planBinarySwitch({ current: A, next: B, existing: [A, prevPath(A)] })) {
      if (step.op === "keep_prev") {
        expect(step.to).not.toBe(A);
      }
    }
  });
});

describe("planRollback and the pointer file", () => {
  test("rollback swaps current and prev", () => {
    expect(planRollback({ current: B, prev: A })).toEqual([{ op: "activate", pointer: { path: A, prevPath: B } }]);
    expect(planRollback({ current: B, prev: null })).toEqual([]);
  });

  test("pointer round trip", () => {
    const pointer = { path: B, prevPath: A };
    expect(parseActiveSidecar(serializeActiveSidecar(pointer))).toEqual(pointer);
  });

  test.each(["", "not json", "null", "[]", "{}", '{"path":""}', '{"path":3}'])("garbage %j gives null", (text) => {
    expect(parseActiveSidecar(text)).toBeNull();
  });

  test("a missing prev is null", () => {
    expect(parseActiveSidecar('{"path":"p"}')).toEqual({ path: "p", prevPath: null });
  });
});
