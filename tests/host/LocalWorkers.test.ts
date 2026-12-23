import { describe, expect, test } from "bun:test";

import { localWorkerGone } from "../../packages/host/src/LocalWorkers";

describe("localWorkerGone", () => {
  const gone = localWorkerGone("box-10", { host: "box", alive: (pid) => pid === 20 });

  test.each([
    ["a pid of this machine that no longer exists", "box-30", true],
    ["a pid of this machine that is alive", "box-20", false],
    ["this worker itself", "box-10", false],
    ["another machine", "other-30", false],
    ["an id that is not a pid", "box-main", false],
  ])("%s", (_name, id, expected) => {
    expect(gone(id)).toBe(expected);
  });
});
