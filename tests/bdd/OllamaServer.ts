import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

/**
 * An Ollama server of the suite's own, with a window big enough for a coding CLI.
 *
 * Claude Code talks to Ollama's own Anthropic endpoint and cannot ask for a context size, so the model runs at the
 * server's default: 4096 tokens. Claude's system prompt and built-in tool definitions are larger than that, the prompt is
 * truncated, and the CLI reports a confusing "output token maximum" error. The fix is the server's setting
 * (`OLLAMA_CONTEXT_LENGTH`). Changing the one a person runs would be a surprise, so the live suite starts a second server
 * on its own port, with the model files shared, and stops it afterwards. The person's server is not touched.
 */
export type OllamaServer = { readonly baseUrl: string; stop(): void };

async function answers(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

/** Start `ollama serve` on `port` with `contextTokens`, or `null` when there is no `ollama` to run. */
export async function startOllama(port: number, contextTokens: number): Promise<OllamaServer | null> {
  const baseUrl = `http://127.0.0.1:${port}`;
  if (await answers(baseUrl)) {
    throw new Error(`something already answers on ${baseUrl}: free the port, or point OLLAMA_BASE_URL at a server with a larger window`);
  }
  let child: ChildProcess;
  try {
    child = spawn("ollama", ["serve"], {
      env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_CONTEXT_LENGTH: String(contextTokens) },
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    return null;
  }
  let failed = false;
  child.once("error", () => {
    failed = true;
  });
  for (let waited = 0; waited < 30_000; waited += 500) {
    if (failed) {
      return null;
    }
    if (await answers(baseUrl)) {
      return {
        baseUrl,
        stop: (): void => {
          if (process.platform === "win32" && child.pid !== undefined) {
            // `ollama serve` starts the runner as a child: stop the whole tree.
            spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          } else {
            child.kill();
          }
        },
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  child.kill();
  return null;
}
