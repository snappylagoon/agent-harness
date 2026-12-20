import { assertNever, createAiClient, createClient, createEndpointRef } from "@agent-harness/client-sdk";
import type { AgentClient, AiClient } from "@agent-harness/client-sdk";

import type { ConnectionPlan } from "./Plan";
import { createSwapChannel } from "./Swap";
import type { SwapChannel } from "./Swap";
import type { SidecarStatus } from "../sidecar/Manager";


export type Connection = {
  readonly mode: ConnectionPlan["mode"];
  readonly client: AgentClient;
  readonly ai?: AiClient;
  readonly swap?: SwapChannel;
  readonly label: string;
  dispose(): Promise<void>;
};

export type ConnectProgress = (status: SidecarStatus) => void;

export async function connect(plan: ConnectionPlan, progress: ConnectProgress = () => undefined): Promise<Connection> {
  switch (plan.mode) {
    case "demo": {
      const { createDemoBackend } = await import("../demo/Backend");
      const demo = createDemoBackend({ delayMs: 40 });
      if (new URLSearchParams(globalThis.location?.search ?? "").get("seed") === "task-folders") {
        const { seedTaskFolders } = await import("../demo/TaskFolderSeed");
        (globalThis as { __taskFolderSeed?: unknown }).__taskFolderSeed = await seedTaskFolders(demo.client);
      }
      return {
        mode: "demo",
        client: demo.client,
        ai: demo.ai,
        label: plan.why === "requested" ? "Demo data (in memory)" : "Demo data: no server given (?api=URL&token=TOKEN)",
        dispose: () => demo.client.close(),
      };
    }
    case "browser": {
      const ref = createEndpointRef({ baseUrl: plan.url, token: plan.token });
      const client = createClient({ endpoint: ref });
      const ai = createAiClient({ endpoint: ref });
      return { mode: "browser", client, ai, swap: createSwapChannel(ref), label: plan.url, dispose: () => client.close() };
    }
    case "tauri": {
      const { startSidecarConnection } = await import("../native/Tauri");
      return await startSidecarConnection(progress);
    }
    default:
      return assertNever(plan, "connection mode");
  }
}
