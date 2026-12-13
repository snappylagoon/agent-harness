import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { httpFixture } from "./Support";

// `mcp_install`: the model connects an MCP server (by URL, or by the command that starts it) after a person approves the call. What it makes is a server of the
// person's: listed, kept in the state folder, and back after a restart.

const STDIO_SCRIPT = resolve("tests/mcp/fixtures/StdioServer.ts");
const kernels: IKernel[] = [];
const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const stop of stops.splice(0)) {
    stop();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

const stateDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-install-"));
  dirs.push(dir);
  return join(dir, "mcp");
};
async function boot(state: string, installTool?: boolean): Promise<IKernel> {
  const kernel = await bootHarness({ plugins: [{ id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { stateDir: state, ...(installTool === undefined ? {} : { installTool }) } }] as never });
  kernels.push(kernel);
  return kernel;
}
const install = async (kernel: IKernel, input: Record<string, unknown>): Promise<unknown> => await kernel.root.tools.get("mcp_install")!.handler(input, {} as never);
const names = (kernel: IKernel): string[] => kernel.root.tools.list().map((row) => row.id).filter((id) => id.includes("___")).sort();

async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("STALE: the restored server did not connect");
}

describe("mcp_install", () => {
  test("is a write tool that is never unasked, and can be left out", async () => {
    const kernel = await boot(stateDir());
    const entry = kernel.root.tools.get("mcp_install")!;
    expect(entry.access).toBe("write");
    expect(entry.unasked).toBeUndefined();
    expect((await boot(stateDir(), false)).root.tools.has("mcp_install")).toBe(false);
  });

  test("connects a server started by a command, keeps it, and brings it back after a restart", async () => {
    const state = stateDir();
    const kernel = await boot(state);
    expect(String(await install(kernel, { id: "fx", command: "bun", args: [STDIO_SCRIPT] }))).toContain("connected fx (stdio, 3 tool(s))");
    expect(names(kernel)).toEqual(["fx___add", "fx___delete_all", "fx___echo"]);
    expect(JSON.parse(readFileSync(join(state, "mcp-servers.json"), "utf8")).servers[0]).toMatchObject({ id: "fx", command: ["bun", STDIO_SCRIPT] });
    await kernel.dispose();
    kernels.pop();
    const again = await boot(state);
    await until(() => names(again).length === 3);
    expect(names(again)[0]).toBe("fx___add");
  });

  test("connects by URL with a token that is the name of a variable", async () => {
    const web = httpFixture();
    stops.push(() => web.stop());
    process.env["INSTALL_TEST_TOKEN"] = "t0k3n";
    try {
      const kernel = await boot(stateDir());
      expect(String(await install(kernel, { id: "web", url: web.url, token_env: "INSTALL_TEST_TOKEN" }))).toContain("connected web (http, 3 tool(s))");
      expect(web.seen).toContain("Bearer t0k3n");
    } finally {
      delete process.env["INSTALL_TEST_TOKEN"];
    }
  });

  test.each([
    ["neither a url nor a command", { id: "a" }, "invalid_server"],
    ["both a url and a command", { id: "a", url: "http://127.0.0.1:1/mcp", command: "bun" }, "invalid_server"],
    ["a bad id", { id: "Bad Id", command: "bun" }, "mcp_server_invalid"],
    ["a secret written as its value", { id: "a", command: "bun", env: { GITHUB_TOKEN: "ghp_realvalue" } }, "mcp_server_invalid"],
    ["a command that does not start", { id: "a", command: "no-such-program-xyz" }, "mcp_connect_failed"],
  ])("refuses %s", async (_name, input, code) => {
    const kernel = await boot(stateDir());
    await expect(install(kernel, input)).rejects.toMatchObject({ error: { code } });
  });
});
