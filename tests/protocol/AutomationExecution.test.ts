import { expect, test } from "bun:test";
import { AUTOMATION_CEILINGS, automationOrigin, automationPolicyValid, type AutomationExecutionPolicy } from "@agent-harness/protocol/AutomationExecution";

const policy = (): AutomationExecutionPolicy => ({ network: { kind: "public_origins", origins: ["https://example.com"] }, uploadFileIds: [], capture: { kind: "standard", screenshots: true, downloads: false, logs: false }, limits: { ...AUTOMATION_CEILINGS } });

test.each([
  ["https://EXAMPLE.com:443/", "https://example.com"], ["https://example.com", "https://example.com"],
  ["file:///tmp/source", null], ["http://127.1", null], ["http://2130706433", null], ["http://[::1]", null],
  ["http://localhost", null], ["http://host.internal", null], ["https://u:p@example.com", null],
  ["http://localhost.", null], ["http://host.local.", null],
  ["https://example.com/path", null], ["https://example.com/?token=x", null], ["not an origin", null],
] as const)("origin %s normalizes or rejects", (value, expected) => expect(automationOrigin(value)).toBe(expected));

test("effective policy accepts only normalized exact origins and independently authorized trace", () => {
  expect(automationPolicyValid(policy())).toBe(true);
  expect(automationPolicyValid({ ...policy(), network: { kind: "public_origins", origins: ["https://EXAMPLE.com"] } })).toBe(false);
  expect(automationPolicyValid({ ...policy(), network: { kind: "public_origins", origins: ["https://example.com", "https://example.com"] } })).toBe(false);
  expect(automationPolicyValid({ ...policy(), capture: { kind: "sensitive_trace", authorizationId: "", screenshots: true, downloads: false, logs: false } })).toBe(false);
  expect(automationPolicyValid({ ...policy(), capture: { kind: "sensitive_trace", authorizationId: "grant-1", screenshots: true, downloads: false, logs: false } })).toBe(true);
});

test.each(Object.keys(AUTOMATION_CEILINGS) as (keyof typeof AUTOMATION_CEILINGS)[])("%s may only narrow its ceiling", key => {
  for (const value of [0, -1, 0.5, Infinity, AUTOMATION_CEILINGS[key] + 1]) expect(automationPolicyValid({ ...policy(), limits: { ...AUTOMATION_CEILINGS, [key]: value } })).toBe(false);
  expect(automationPolicyValid({ ...policy(), limits: { ...AUTOMATION_CEILINGS, [key]: 1 } })).toBe(true);
});

test("execution contract leaf bundles for browsers without runtime or storage imports", async () => {
  const inputs: string[] = [];
  const bundle = await Bun.build({ entrypoints: ["packages/protocol/src/AutomationExecution.ts"], target: "browser", plugins: [{ name: "closure", setup(build) { build.onLoad({ filter: /./ }, args => { inputs.push(args.path.replaceAll("\\", "/")); return undefined; }); } }] });
  expect(bundle.success).toBe(true);
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toEndWith("/packages/protocol/src/AutomationExecution.ts");
});
