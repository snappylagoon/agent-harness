import { expect, test } from "bun:test";
import { selfEditDeploymentId } from "@agent-harness/core";

test("installed identity retains the whole native volume and file identity", () => {
  const fileId = "0123456789abcdef".repeat(3);
  expect(selfEditDeploymentId(fileId)).toBe(`deployment:${fileId}`);
  expect(selfEditDeploymentId(fileId)).toHaveLength(59);
  expect(selfEditDeploymentId("f" + fileId.slice(1))).not.toBe(selfEditDeploymentId(fileId));
  expect(selfEditDeploymentId(fileId.slice(0, -1) + "0")).not.toBe(selfEditDeploymentId(fileId));
});

test.each(["", "legacy", "a".repeat(47), "a".repeat(49), "A".repeat(48), "g".repeat(48)])("noncanonical native identity refuses (%#)", fileId => {
  expect(() => selfEditDeploymentId(fileId)).toThrow("self_edit_deployment_identity_invalid");
});
