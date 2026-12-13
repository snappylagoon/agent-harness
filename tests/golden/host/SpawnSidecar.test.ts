import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { launchToken, makeStopper, parseListening, processName } from "../../../scripts/golden/SpawnSidecar";

describe("parseListening", () => {
  const cases: [string, string, unknown][] = [
    ["the listening line", '{"event":"listening","port":8080,"url":"http://127.0.0.1:8080"}', { event: "listening", port: 8080, url: "http://127.0.0.1:8080" }],
    ["another event", '{"event":"other","port":1,"url":"x"}', undefined],
    ["a missing port", '{"event":"listening","url":"x"}', undefined],
    ["plain text", "api: something", undefined],
    ["JSON null", "null", undefined],
  ];
  test.each(cases)("%s", (_name, line, expected) => {
    expect(parseListening(line)).toEqual(expected as never);
  });
});

test("the process name carries the golden prefix and the id", () => {
  expect(processName("G50")).toBe(`${HARNESS_NAME}-golden-G50`);
});

test("a launch token is agha_launch_ and 43 characters, and a new one differs", () => {
  const token = launchToken();
  expect(token).toMatch(/^agha_launch_[0-9a-zA-Z]{43}$/);
  expect(launchToken()).not.toBe(token);
});

describe("stop", () => {
  const fake = (exited: Promise<number>) => {
    const calls = { stdin: 0, kill: [] as number[], cleanup: 0 };
    const stop = makeStopper({
      child: { pid: 4242, exited, closeStdin: () => void calls.stdin++ },
      graceMs: 50,
      killTree: (pid) => void calls.kill.push(pid),
      cleanup: () => void calls.cleanup++,
      error: () => undefined,
    });
    return { calls, stop };
  };

  test("is idempotent: one stdin close, one cleanup, the same answer", async () => {
    const { calls, stop } = fake(Promise.resolve(0));
    const [a, b] = await Promise.all([stop(), stop()]);
    expect(await stop()).toEqual({ exitCode: 0 });
    expect([a, b]).toEqual([{ exitCode: 0 }, { exitCode: 0 }]);
    expect(calls).toEqual({ stdin: 1, kill: [], cleanup: 1 });
  });

  test("kills its own pid only after the grace period", async () => {
    let end: (code: number) => void = () => undefined;
    const { calls, stop } = fake(new Promise<number>((resolve) => (end = resolve)));
    const stopping = stop();
    await Bun.sleep(100);
    expect(calls.kill).toEqual([4242]);
    end(1);
    expect(await stopping).toEqual({ exitCode: 1 });
  });
});
