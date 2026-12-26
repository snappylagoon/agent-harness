import { afterEach, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { FilePane } from "@agent-harness/app/features/files/FilePane";
import { openTranscriptFile } from "@agent-harness/app/features/files/OpenFile";
import type { FileLinkTarget } from "@agent-harness/app/features/markdown/FileLink";
import { Markdown } from "@agent-harness/app/features/markdown/Markdown";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { setDockController } from "@agent-harness/app/features/layout/useDockKeys";

import { cleanup, fireEvent, render, releaseDom, waitFor } from "./Dom";
import { editorViewOf } from "./EditorDom";

releaseDom();
afterEach(cleanup);


const FILE = { path: "/w/a.ts", content: "const a = 1;\n", size: 13, mtimeMs: 1, truncated: false, encoding: "utf8", bom: false, lineEnding: "lf" } as const;

function show(view: AgentClient["files"]["view"], pane = <FilePane projectId="p1" path="/w/a.ts" />) {
  const client = { files: { view } } as unknown as AgentClient;
  return render(
    <ClientProvider value={{ client, mode: "demo", label: "stub" }}>
      <QueryClientProvider client={createQueryClient()}>
        {pane}
      </QueryClientProvider>
    </ClientProvider>,
  );
}

test("Ready: the file shows read-only", async () => {
  const { container } = show(async () => FILE);
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  await waitFor(() => expect(container.querySelector(".cm-content")!.textContent).toContain("const a = 1;"));
});

test("clicking a streamed assistant file link opens the dock tab", () => {
  const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
  setDockController({ scope, api: () => null });
  try {
    const openFile = (target: FileLinkTarget) => openTranscriptFile("source", "turn", target);
    const { getByRole } = render(<Markdown streaming openFile={openFile}>{"[source](file:///C:/Work%20Tree/a.ts#L3C5)"}</Markdown>);
    fireEvent.click(getByRole("button", { name: "source" }));
    const layout = getLayout(scope);
    expect(layout.panes[layout.active!]).toMatchObject({
      sessionId: "source", fileTurnId: "turn", path: "C:/Work Tree/a.ts", filePosition: { line: 3, column: 5 },
    });
  } finally {
    setDockController(null);
    resetLayouts();
  }
});

test("a transcript file reads with its own turn scope and places the caret at its source position", async () => {
  const { container } = show(async (request) => {
    expect(request).toMatchObject({ sessionId: "source", turnId: "turn", path: "a.ts" });
    return { ...FILE, content: "first\nsecond\nlast" };
  }, <FilePane sessionId="source" turnId="turn" path="a.ts" position={{ line: 2, column: 3 }} />);
  await waitFor(() => {
    const element = container.querySelector<HTMLElement>(".cm-editor")!;
    expect(editorViewOf(element).state.selection.main.head).toBe(8);
  });
});

test.each([
  [AiErrorCode.PathNotGranted, "This file is not in a folder you granted."],
  [AiErrorCode.BinaryFile, "Binary file: not shown."],
])("Error %s shows its message, and Retry reads again", async (code, message) => {
  let reads = 0;
  const { container, findByRole } = show(async () => {
    reads += 1;
    if (reads === 1) throw new AgentError({ code, message: "x", details: null });
    return FILE;
  });
  const retry = await findByRole("button", { name: "Retry" });
  expect(container.textContent).toContain(message);
  fireEvent.click(retry);
  await waitFor(() => expect(container.querySelector(".cm-content")).not.toBeNull());
  expect(reads).toBe(2);
});
