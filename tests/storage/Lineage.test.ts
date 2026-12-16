import { describe, expect, test } from "bun:test";

import { LineageKind, LineageOrigin } from "@agent-harness/core";
import { newLineage } from "@agent-harness/sessions/records/index";
import { fresh } from "../db/support";

// The lineage rows (`task_lineage`) on the libSQL store: insert only, no foreign key.

describe("the task_lineage repository", () => {
  test("a row is stored whole and its creation time is set", async () => {
    const { uow } = fresh();
    await uow.lineage.put(newLineage({ id: "l1", tenant: "t", projectId: "p", parentKind: LineageKind.Session, parentId: "s", childKind: LineageKind.TaskFolder, childId: "p/x", origin: LineageOrigin.Cli, createdBy: "ann" }));
    await uow.commit();
    const [stored] = await uow.lineage.listByProject("t", "p");
    expect(stored).toMatchObject({ id: "l1", parentKind: "session", parentId: "s", childKind: "task_folder", childId: "p/x", origin: "cli", createdBy: "ann" });
    expect(stored?.createdAt).toBeInstanceOf(Date);
  });
});
