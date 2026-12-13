import { afterEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { useUploadQueue } from "@agent-harness/app/features/attachments/useUploadQueue";
import type { UploadQueue } from "@agent-harness/app/features/attachments/useUploadQueue";
import type { AgentClient } from "@agent-harness/client-sdk";

import { cleanup, render, waitFor } from "./Dom";

// The upload queue of a session in the DOM: files go up one at a time, even when a second drop comes while the first is still going.
// Registered by `Ui.test.tsx`.

const file = (name: string): File => new File(["x"], name);

/** A client whose `files.attach` takes a moment and records how many calls overlap. */
function slowClient(gate: { max: number; active: number; order: string[] }): AgentClient {
  return {
    files: {
      attach: async (params: { name: string }) => {
        gate.active += 1;
        gate.max = Math.max(gate.max, gate.active);
        gate.order.push(params.name);
        await new Promise((resolve) => setTimeout(resolve, 15));
        gate.active -= 1;
        return {};
      },
    },
  } as unknown as AgentClient;
}

function mount(client: AgentClient): { queue: () => UploadQueue } {
  let latest: UploadQueue | null = null;
  function Probe() {
    latest = useUploadQueue("s1");
    return null;
  }
  render(
    <ClientProvider value={{ client, mode: "demo", label: "t" }}>
      <QueryClientProvider client={createQueryClient()}>
        <Probe />
      </QueryClientProvider>
    </ClientProvider>,
  );
  return { queue: () => latest! };
}

export function uploadQueueTests(): void {
  afterEach(() => cleanup());

  describe("upload queue", () => {
    test("two drops in a row go up one file at a time, in the order dropped", async () => {
      const gate = { max: 0, active: 0, order: [] as string[] };
      const { queue } = mount(slowClient(gate));
      const first = queue().upload([file("a.txt"), file("b.txt")]);
      const second = queue().upload([file("c.txt")]);
      await Promise.all([first, second]);
      await waitFor(() => expect(queue().uploads.map((item) => item.status)).toEqual(["done", "done", "done"]));
      expect(gate.max).toBe(1);
      expect(gate.order).toEqual(["a.txt", "b.txt", "c.txt"]);
    });

    test("a failed file does not stop the ones behind it, and a drop after the queue went idle starts a new run", async () => {
      const gate = { max: 0, active: 0, order: [] as string[] };
      const client = slowClient(gate);
      const attach = client.files.attach;
      (client.files as { attach: unknown }).attach = async (params: { name: string }, ...rest: unknown[]) => {
        if (params.name === "bad.txt") {
          throw new Error("refused");
        }
        return (attach as (...args: unknown[]) => Promise<unknown>)(params, ...rest);
      };
      const { queue } = mount(client);
      await queue().upload([file("bad.txt"), file("ok.txt")]);
      await waitFor(() => expect(queue().uploads.map((item) => item.status)).toEqual(["failed", "done"]));
      await queue().upload([file("later.txt")]);
      await waitFor(() => expect(queue().uploads.map((item) => item.status)).toEqual(["failed", "done", "done"]));
      expect(gate.order).toEqual(["ok.txt", "later.txt"]);
    });
  });
}
