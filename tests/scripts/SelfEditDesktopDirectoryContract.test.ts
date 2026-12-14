import { expect, test } from "bun:test";
import { selfEditDeploymentId } from "@agent-harness/core";
import { desktopControllerRecordSchema } from "../../scripts/selfedit/DesktopController";

const directoryId = "d".repeat(48), process = { pid: 1, createdAt: "1" };
const script = { program: "C:/private/bun.exe", programDigest: "a".repeat(64), script: "C:/private/entry.js", scriptDigest: "b".repeat(64), assets: [] };
const record = { version: 1, tier: "trusted_bun_script", clientTier: "desktop", helper: { program: "C:/private/helper.exe", digest: "a".repeat(64) }, driver: script, engine: script,
  resource: { pipeName: "private", owner: process, sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48), sourceGeneration: 1, generation: 1,
    sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: directoryId, deploymentId: selfEditDeploymentId(directoryId) }, stage: { kind: "prepared" } };

test("directory registration stays separate from generation file fences", () => {
  expect(desktopControllerRecordSchema.parse(record).resource.deploymentId).toBe(selfEditDeploymentId(directoryId));
});

test.each(["legacy", "wrong_scope", "malformed_directory"])("desktop bootstrap refuses %s registration", kind => {
  const input = structuredClone(record);
  if (kind === "legacy") for (const key of ["sourceDirectoryFileId", "deploymentDirectoryFileId", "deploymentId"]) delete (input.resource as Record<string, unknown>)[key];
  if (kind === "wrong_scope") input.resource.deploymentId = selfEditDeploymentId(input.resource.deploymentFileId);
  if (kind === "malformed_directory") input.resource.deploymentDirectoryFileId = "invalid";
  expect(desktopControllerRecordSchema.safeParse(input).success).toBe(false);
});
