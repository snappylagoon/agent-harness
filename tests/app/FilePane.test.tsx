import { afterEach, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { FilePane } from "@agent-harness/app/features/files/FilePane";

import { cleanup, fireEvent, render, releaseDom, waitFor } from "./Dom";

releaseDom();
afterEach(cleanup);

// The body of a file tab: Loading, then Ready or Error (with Retry), from a client whose `files.view` is a stub.

const FILE = { path: "/w/a.ts", content: "const a = 1;\n", size: 13, mtimeMs: 1, truncated: false, encoding: "utf8" };

function show(view: () => Promise<typeof FILE>) {
  const client = { files: { view } } as unknown as AgentClient;
  return render(
    <ClientProvider value={{ client, mode: "demo", label: "stub" }}>
      <QueryClientProvider client={createQueryClient()}>
        <FilePane projectId="p1" path="/w/a.ts" />
      </QueryClientProvider>
    </ClientProvider>,
  );
}

test("Ready: the file shows read-only", async () => {
  const { container } = show(async () => FILE);
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  await waitFor(() => expect(container.querySelector(".cm-content")!.textContent).toContain("const a = 1;"));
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
