import { expect, test } from "bun:test";

import { newSessionType } from "@agent-harness/sessions";
import { openStorage } from "@agent-harness/storage/Storage";
import { withLocalFile } from "../db/LocalFile";

test.each(["libsql", "sqlite"])("%s file reader sees a committed snapshot while writes proceed", async (scheme) => withLocalFile("agh-reader-", async (file) => {
  await using storage = await openStorage(scheme + ":" + file, { busyMs: 0 });
  await storage.createSchema();
  if (storage.readOnlyUnit === undefined) throw new Error("expected a file reader");

  await using writer = await storage.unitOfWork();
  await writer.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  await using reader = await storage.readOnlyUnit();

  expect(await reader.sessionTypes.get("chat")).toBeNull();
  await writer.commit();
  expect(await reader.sessionTypes.get("chat")).toBeNull();
  await reader.commit();

  await using single = await storage.readOnlyUnit(undefined, "autocommit");
  expect(await single.sessionTypes.get("chat")).toMatchObject({ name: "Chat" });
  await expect(single.sessionTypes.add(newSessionType({ code: "write", name: "Write" }))).rejects.toThrow(/readonly/i);
}), 5_000);
