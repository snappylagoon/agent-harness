import "./Dom";

import { afterEach, describe, expect, test } from "bun:test";

import { decodeBase64 } from "@agent-harness/app/features/terminal/Base64";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { terminalPaneId } from "@agent-harness/app/features/layout/Layout";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { setDockController } from "@agent-harness/app/features/layout/useDockKeys";
import { RunSetupKind, runSetupInTerminal } from "@agent-harness/app/features/workspaces/RunSetup";

const scope = { kind: LayoutScopeKind.Project, id: "p1" } as const;
const run = { repo: "api", cwd: "/w/fix-1/api", command: "bun install", hash: "abc" };

function fakeClient(options: { readonly createFails?: boolean } = {}) {
  const calls = { create: [] as unknown[], input: [] as { id: string; dataB64: string }[] };
  const client = {
    terminals: {
      create: async (params: unknown) => {
        calls.create.push(params);
        if (options.createFails === true) throw new Error("no terminals");
        return { id: "t1", cwd: run.cwd, title: "Setup: api" };
      },
      input: async (params: { id: string; dataB64: string }) => {
        calls.input.push(params);
        return { bytes: 0 };
      },
    },
  };
  return { client: client as never, calls };
}

describe("runSetupInTerminal", () => {
  afterEach(() => {
    setDockController(null);
    resetLayouts();
  });

  test("does nothing without a dock", async () => {
    const { client, calls } = fakeClient();
    expect(await runSetupInTerminal(client, "p1", run)).toEqual({ kind: RunSetupKind.NoDock });
    expect(calls.create.length).toBe(0);
    expect(calls.input.length).toBe(0);
  });

  test("opens a pane in the worktree folder and types the command once", async () => {
    setDockController({ scope, api: () => null });
    const { client, calls } = fakeClient();
    expect(await runSetupInTerminal(client, "p1", run)).toEqual({ kind: RunSetupKind.Ran, terminalId: "t1" });
    expect(calls.create.length).toBe(1);
    expect((calls.create[0] as { cwd: string; projectId: string }).cwd).toBe(run.cwd);
    expect((calls.create[0] as { projectId: string }).projectId).toBe("p1");
    expect(getLayout(scope).panes[terminalPaneId("t1")]).toBeDefined();
    expect(calls.input.length).toBe(1);
    expect(new TextDecoder().decode(decodeBase64(calls.input[0]!.dataB64))).toBe("bun install\r");
  });

  test("a refused create answers failed and types nothing", async () => {
    setDockController({ scope, api: () => null });
    const { client, calls } = fakeClient({ createFails: true });
    const result = await runSetupInTerminal(client, "p1", run);
    expect(result.kind).toBe(RunSetupKind.Failed);
    expect(calls.input.length).toBe(0);
  });
});
