import { describe, expect, test } from "bun:test";

import { newBrowserProfile } from "@agent-harness/sessions/records/index";
import { fresh } from "../db/support";

// The browser access profiles (docs/BROWSER_PROFILES.md) on the libSQL store: one behaviour each. The name and pattern rules are the host's.

describe("the browser_profiles repository", () => {
  test("a profile is created, and read back by id and by name with its patterns in order", async () => {
    const { uow } = fresh();
    await uow.browserProfiles.put(newBrowserProfile({ id: "news", name: "News", description: "reading", mode: "allow_list", patterns: ["b.com", "*.a.com"] }));
    await uow.commit();
    expect(await uow.browserProfiles.get("news")).toMatchObject({ id: "news", name: "News", description: "reading", mode: "allow_list", patterns: ["b.com", "*.a.com"] });
    expect((await uow.browserProfiles.getByName("News"))?.id).toBe("news");
  });

  test("a put with the same id replaces the profile, keeps its creation time and moves with a rename", async () => {
    const { uow } = fresh();
    const first = await uow.browserProfiles.put(newBrowserProfile({ id: "p", name: "One", patterns: ["a.com"] }));
    await uow.commit();
    const second = await uow.browserProfiles.put(newBrowserProfile({ id: "p", name: "Renamed", mode: "allow_list", patterns: ["b.com"] }));
    await uow.commit();
    expect(second.createdAt).toEqual(first.createdAt);
    expect(await uow.browserProfiles.list()).toMatchObject([{ id: "p", name: "Renamed", mode: "allow_list", patterns: ["b.com"] }]);
  });

  test("an identical put returns the stored row untouched", async () => {
    const { uow } = fresh();
    const first = await uow.browserProfiles.put(newBrowserProfile({ id: "p", name: "One", patterns: ["a.com"] }));
    await uow.commit();
    expect(await uow.browserProfiles.put(newBrowserProfile({ id: "p", name: "One", patterns: ["a.com"] }))).toEqual(first);
  });

  test("the profiles are listed by name", async () => {
    const { uow } = fresh();
    await uow.browserProfiles.put(newBrowserProfile({ id: "z", name: "Zed" }));
    await uow.browserProfiles.put(newBrowserProfile({ id: "a", name: "Alpha" }));
    await uow.commit();
    expect((await uow.browserProfiles.list()).map((profile) => profile.name)).toEqual(["Alpha", "Zed"]);
  });

  test.each([
    ["a row", "p", true],
    ["a missing id", "missing", false],
  ])("a delete of %s says whether one was there", async (_name, id, removed) => {
    const { uow } = fresh();
    await uow.browserProfiles.put(newBrowserProfile({ id: "p", name: "One" }));
    await uow.commit();
    expect(await uow.browserProfiles.delete(id)).toBe(removed);
  });
});
