import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, releaseDom, render, waitFor } from "./Dom";

import type { ReactNode } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { entriesOf, rootsOf } from "@agent-harness/app/features/files/FileExplorer";
import { useAllOfferings, useOfferings } from "@agent-harness/app/features/models/Offerings";
import { rootScopeQuery } from "@agent-harness/app/features/sessions/RootSession";
import { archivedRowsOf } from "@agent-harness/app/features/settings/ArchivedSessionsTab";
import { useProjectRepos, useWorkspaceFolders } from "@agent-harness/app/features/settings/FolderLists";

// One query key holds one shape: a list read by two components (in either order) shows each its own view of the same host items.

releaseDom();
afterEach(() => cleanup());

const client = {
  models: { list: async () => ({ items: [{ address: "p:on", enabled: true }, { address: "p:off", enabled: false }] }) },
  workspace: { folders: { list: async () => ({ items: [{ path: "/w", access: "full" }] }) } },
  projects: { repos: { list: async () => ({ items: [{ id: "r1", path: "/r", kind: "git" }] }) } },
} as unknown as AgentClient;

const Texts = ({ id, texts }: { id: string; texts: readonly string[] | undefined }) => <p data-testid={id}>{(texts ?? ["loading"]).join(",")}</p>;
const Enabled = () => <Texts id="enabled" texts={useOfferings().data?.map((offering) => offering.address)} />;
const All = () => <Texts id="all" texts={useAllOfferings().data?.map((offering) => offering.address)} />;
const Workspace = () => <Texts id="workspace" texts={useWorkspaceFolders({ select: (items) => items.map((folder) => `${folder.path}:${folder.access}`) }).data} />;
const Repos = () => <Texts id="repos" texts={useProjectRepos("p1", { select: (items) => items.map((repo) => `${repo.id}:${repo.path}`) }).data} />;
const Raw = () => <Texts id="raw" texts={useWorkspaceFolders().data?.map((folder) => folder.path)} />;

/** Mount `first`, wait for it, then add `second` to the same query cache. */
async function inOrder(first: ReactNode, second: ReactNode, ready: string) {
  const queries = createQueryClient();
  const tree = (children: ReactNode) => (
    <QueryClientProvider client={queries}>
      <ClientProvider value={{ client, mode: "demo", label: "test" }}>{children}</ClientProvider>
    </QueryClientProvider>
  );
  const view = render(tree(first));
  await waitFor(() => expect(view.getByTestId(ready).textContent).not.toBe("loading"));
  view.rerender(tree(<>{first}{second}</>));
  return view;
}

describe("two views of one list", () => {
  test.each<[string, ReactNode, ReactNode, string, string, string, string]>([
    ["the composer's models, then the Models screen", <Enabled />, <All />, "enabled", "p:on", "all", "p:on,p:off"],
    ["the Models screen, then the composer's models", <All />, <Enabled />, "all", "p:on,p:off", "enabled", "p:on"],
    ["the chip's folders, then the tab", <Workspace />, <Raw />, "workspace", "/w:full", "raw", "/w"],
    ["the tab's folders, then the chip", <Raw />, <Workspace />, "raw", "/w", "workspace", "/w:full"],
  ])("%s", async (_name, first, second, firstId, firstText, secondId, secondText) => {
    const view = await inOrder(first, second, firstId);
    await waitFor(() => expect(view.getByTestId(secondId).textContent).toBe(secondText));
    expect(view.getByTestId(firstId).textContent).toBe(firstText);
  });

  test("a project's repos keep their id and kind under the key the chip reads", async () => {
    const view = await inOrder(<Repos />, <Repos />, "repos");
    expect(view.getAllByTestId("repos").map((node) => node.textContent)).toEqual(["r1:/r", "r1:/r"]);
  });
});

describe("the other keys hold the host's answer", () => {
  test("the root scope has one query for the hook and the navigation owner", async () => {
    const fake = { sessions: { get: async () => ({ session: { parentSessionId: null } }), project: { get: async () => ({ project: { id: "p9" } }) } } };
    const query = rootScopeQuery(fake, "s1");
    expect(query.queryKey).toEqual(["sessions", "root", "s1"]);
    expect(await query.queryFn()).toEqual({ rootId: "s1", projectId: "p9" });
  });

  test.each([
    ["a tree of roots", { roots: [{ name: "a", path: "/a" }] }, [{ name: "a", path: "/a" }], { entries: [], truncated: false }],
    ["a folder", { entries: [{ name: "f", path: "/a/f", type: "file" }], truncated: true }, [], { entries: [{ name: "f", path: "/a/f", type: "file" }], truncated: true }],
  ])("the file tree answer of %s gives its roots and its entries", (_name, answer, roots, entries) => {
    expect(rootsOf(answer as never)).toEqual(roots as never);
    expect(entriesOf(answer as never)).toEqual(entries as never);
  });

  test("the archived rows come from the sessions and the projects that own them", () => {
    const session = { id: "s1", title: null, agentRef: "a", updatedAt: "t", labels: {}, parentSessionId: null };
    const [row] = archivedRowsOf({ sessions: [session], projectOf: [["s1", { id: "p1", name: "Shop" }]] });
    expect([row?.title, row?.projectId, row?.projectName]).toEqual(["Untitled session", "p1", "Shop"]);
  });
});
