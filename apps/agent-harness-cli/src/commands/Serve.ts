import type { Command } from "../Command";
import { EXIT } from "../Exit";

export const serve: Command = {
  path: ["serve"],
  summary: "Start the API server (the same program as agent-harness-api; `agha serve --help` for its flags)",
  usage: "[flags]",
  min: 0,
  max: Infinity,
  flags: [],
  client: false,
  raw: true,
  examples: ["AGENT_HARNESS_LAUNCH_TOKEN=agha_launch_... agha serve --plugins config/plugins.yaml --port 8787"],
  async run(ctx) {
    const { serve: startServer } = await import("@agent-harness/api/Serve");
    const { bundledOptions } = await import("@agent-harness/api/Modules");
    const running = await startServer(ctx.args, ctx.io.env, (line) => ctx.io.stdout(`${line}\n`), bundledOptions());
    if (running === null) {
      return EXIT.ok;
    }
    const stop = (): void => void running.server.stop();
    ctx.io.signal?.addEventListener("abort", stop, { once: true });
    await running.server.closed;
    return EXIT.ok;
  },
};
