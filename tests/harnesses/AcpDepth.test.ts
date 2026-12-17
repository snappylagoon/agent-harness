/** The loop guard on the harness side: a child ACP agent gets the depth of the parent's environment plus 1. */
import { describe, expect, it } from "bun:test";
import { ACP_DEPTH_ENV, acpDepthOf, nextAcpDepthEnv } from "../../packages/acp/src";
import { acpChildEnv } from "../../packages/harnesses/src/acp/AcpProcess";

describe("child ACP depth", () => {
  it.each([
    ["no depth", {}, "1"],
    ["depth 1", { [ACP_DEPTH_ENV]: "1" }, "2"],
    ["depth 2", { [ACP_DEPTH_ENV]: "2" }, "3"],
    ["an unreadable depth", { [ACP_DEPTH_ENV]: "many" }, "1"],
    ["a negative depth", { [ACP_DEPTH_ENV]: "-4" }, "1"],
  ] as const)("%s", (_label, parent, expected) => {
    expect(nextAcpDepthEnv(parent)).toEqual({ [ACP_DEPTH_ENV]: expected });
    expect(acpDepthOf(nextAcpDepthEnv(parent))).toBe(Number(expected));
  });

  it("the child env keeps the caller's variables and overrides a stale depth", () => {
    const env = acpChildEnv({ PATH: "/bin", [ACP_DEPTH_ENV]: "0" }, { [ACP_DEPTH_ENV]: "2" });
    expect(env).toEqual({ PATH: "/bin", [ACP_DEPTH_ENV]: "3" });
  });
});
