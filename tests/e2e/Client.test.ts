import { describe, expect, test } from "bun:test";

import { currentSidecar } from "./Client";

const call = (seq: number, port: number, authorization: string = "Bearer t") => ({ seq, url: `http://127.0.0.1:${port}/api/v1/harness/sessions`, authorization });

describe("currentSidecar", () => {
  test("is the sidecar of the last authorised call, not the first (a reload starts a new sidecar)", () => {
    expect(currentSidecar([call(2, 6000), call(0, 5000), call(1, 5000)])).toEqual({ baseUrl: "http://127.0.0.1:6000", token: "t" });
  });

  test("ignores a call with no token and a call to another host", () => {
    const other = { seq: 9, url: "https://example.com/x", authorization: "Bearer o" };
    expect(currentSidecar([call(1, 5000), call(2, 6000, ""), other])).toEqual({ baseUrl: "http://127.0.0.1:5000", token: "t" });
    expect(currentSidecar([])).toBeNull();
  });
});
