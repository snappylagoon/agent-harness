import { describe, expect, test } from "bun:test";

import { newToolGroup } from "@agent-harness/sessions/records/index";
import { fresh } from "../db/support";

// The custom tool groups (docs/TOOL_GROUPS.md) on the libSQL store: one behaviour each. The derived-id and duplicate-name rules
// are the host's (tests/host/ToolGroups.test.ts), over the repository's unique name.

describe("the tool_groups repository", () => {
  test("a group is created, and read back by id and by name with its members in order", async () => {
    const { uow } = fresh();
    await uow.toolGroups.put(newToolGroup({ id: "browsing", name: "Browsing", description: "web", members: ["browser_*", "web_fetch"] }));
    await uow.commit();
    expect(await uow.toolGroups.get("browsing")).toMatchObject({ id: "browsing", name: "Browsing", description: "web", members: ["browser_*", "web_fetch"] });
    expect((await uow.toolGroups.getByName("Browsing"))?.id).toBe("browsing");
  });

  test("a put with the same id replaces the group and keeps its creation time", async () => {
    const { uow } = fresh();
    const first = await uow.toolGroups.put(newToolGroup({ id: "g", name: "One", members: ["a"] }));
    await uow.commit();
    const second = await uow.toolGroups.put(newToolGroup({ id: "g", name: "Renamed", members: ["b", "c"] }));
    await uow.commit();
    expect(second.createdAt).toEqual(first.createdAt);
    expect(await uow.toolGroups.list()).toMatchObject([{ id: "g", name: "Renamed", members: ["b", "c"] }]);
  });

  test("the groups are listed by name", async () => {
    const { uow } = fresh();
    await uow.toolGroups.put(newToolGroup({ id: "z", name: "Zed" }));
    await uow.toolGroups.put(newToolGroup({ id: "a", name: "Alpha" }));
    await uow.commit();
    expect((await uow.toolGroups.list()).map((group) => group.name)).toEqual(["Alpha", "Zed"]);
  });

  test("a delete removes the group and says whether one was there", async () => {
    const { uow } = fresh();
    await uow.toolGroups.put(newToolGroup({ id: "g", name: "One" }));
    await uow.commit();
    expect(await uow.toolGroups.delete("g")).toBe(true);
    expect(await uow.toolGroups.delete("g")).toBe(false);
    expect(await uow.toolGroups.get("g")).toBeNull();
  });

  test("two groups cannot share a name", async () => {
    const { uow } = fresh();
    await uow.toolGroups.put(newToolGroup({ id: "a", name: "Same" }));
    await uow.commit();
    await expect(uow.toolGroups.put(newToolGroup({ id: "b", name: "Same" }))).rejects.toThrow();
  });
});
