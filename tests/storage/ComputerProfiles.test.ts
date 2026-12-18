import { describe, expect, test } from "bun:test";

import { newComputerProfile } from "@agent-harness/sessions/records/index";
import { fresh } from "../db/support";

// The computer access profiles (docs/COMPUTER.md) on the libSQL store: one behaviour each. The name and pattern rules are the host's.

describe("the computer_profiles repository", () => {
  test("a profile is created, and read back by id and by name with its patterns in order", async () => {
    const { uow } = fresh();
    await uow.computerProfiles.put(newComputerProfile({ id: "news", name: "News", description: "reading", mode: "allow_list", patterns: ["process:b.exe", "title:*a*"] }));
    await uow.commit();
    expect(await uow.computerProfiles.get("news")).toMatchObject({ id: "news", name: "News", description: "reading", mode: "allow_list", patterns: ["process:b.exe", "title:*a*"] });
    expect((await uow.computerProfiles.getByName("News"))?.id).toBe("news");
  });

  test("a put with the same id replaces the profile, keeps its creation time and moves with a rename", async () => {
    const { uow } = fresh();
    const first = await uow.computerProfiles.put(newComputerProfile({ id: "p", name: "One", patterns: ["process:a.exe"] }));
    await uow.commit();
    const second = await uow.computerProfiles.put(newComputerProfile({ id: "p", name: "Renamed", mode: "allow_list", patterns: ["process:b.exe"] }));
    await uow.commit();
    expect(second.createdAt).toEqual(first.createdAt);
    expect(await uow.computerProfiles.list()).toMatchObject([{ id: "p", name: "Renamed", mode: "allow_list", patterns: ["process:b.exe"] }]);
  });

  test("an identical put returns the stored row untouched", async () => {
    const { uow } = fresh();
    const first = await uow.computerProfiles.put(newComputerProfile({ id: "p", name: "One", patterns: ["process:a.exe"] }));
    await uow.commit();
    expect(await uow.computerProfiles.put(newComputerProfile({ id: "p", name: "One", patterns: ["process:a.exe"] }))).toEqual(first);
  });

  test("the profiles are listed by name", async () => {
    const { uow } = fresh();
    await uow.computerProfiles.put(newComputerProfile({ id: "z", name: "Zed" }));
    await uow.computerProfiles.put(newComputerProfile({ id: "a", name: "Alpha" }));
    await uow.commit();
    expect((await uow.computerProfiles.list()).map((profile) => profile.name)).toEqual(["Alpha", "Zed"]);
  });

  test.each([
    ["a row", "p", true],
    ["a missing id", "missing", false],
  ])("a delete of %s says whether one was there", async (_name, id, removed) => {
    const { uow } = fresh();
    await uow.computerProfiles.put(newComputerProfile({ id: "p", name: "One" }));
    await uow.commit();
    expect(await uow.computerProfiles.delete(id)).toBe(removed);
  });
});
