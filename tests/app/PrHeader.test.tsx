import { afterEach, beforeAll, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render } from "./Dom";

import type { GitPr } from "@agent-harness/app/client/PullRequests";
import type { GitIssueRef } from "@agent-harness/app/client/Issues";
import { PrHeader } from "@agent-harness/app/features/git/PrHeader";
import { setNative } from "@agent-harness/app/native/Native";

releaseDom();
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false; });
afterEach(() => cleanup());

const pr = {
  number: 1562, state: "OPEN", url: "https://github.example/demo/app/pull/1562", title: "Fix", headRef: "fix", baseRef: "main", updatedAt: "2026-11-20T09:00:00Z",
  linkedIssues: [{ number: 41, url: "https://github.example/demo/app/issues/41" }],
} as unknown as GitPr;

describe("the linked issue chips of a pull request", () => {
  test("a chip opens the issue detail pane with a ref and does not open the browser", () => {
    const opened: string[] = [];
    const refs: GitIssueRef[] = [];
    const restore = setNative({ notify: async () => undefined, openExternal: async (url: string) => { opened.push(url); }, openPath: async () => false, pickFiles: async () => [] });
    try {
      const view = render(<PrHeader pr={pr} refreshing={false} onRefresh={() => undefined} onOpenIssue={(ref) => refs.push(ref)} />);
      fireEvent.click(view.getByRole("button", { name: "Open issue #41" }));
      expect(refs).toEqual([{ provider: "github", id: "41", key: "#41" }]);
      expect(opened).toEqual([]);
    } finally { restore(); }
  });
});
