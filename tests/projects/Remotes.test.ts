import { describe, expect, test } from "bun:test";

import { ForgeId } from "@agent-harness/core/Projects";
import { GitError } from "@agent-harness/plugin-projects/Git";
import { forgeOf, parseRemoteUrl, readRemotes } from "@agent-harness/plugin-projects/Remotes";

// Remote URL forms and forge ids (docs/PROJECTS.md).

describe("parseRemoteUrl", () => {
  test.each<[url: string, host: string, owner: string, repo: string, forge: ForgeId | null, extra: object]>([
    ["git@github.com:acme/app.git", "github.com", "acme", "app", ForgeId.Github, { protocol: "ssh", user: "git", port: null }],
    ["ssh://git@gitlab.example.com:2222/team/sub/app.git", "gitlab.example.com", "team/sub", "app", ForgeId.Gitlab, { protocol: "ssh", user: "git", port: 2222 }],
    ["https://user:secret@github.com/acme/app.git", "github.com", "acme", "app", ForgeId.Github, { protocol: "https", user: null }],
    ["https://GitLab.com/group/sub/deep/app/", "gitlab.com", "group/sub/deep", "app", ForgeId.Gitlab, { protocol: "https" }],
    ["https://bitbucket.org/acme/app", "bitbucket.org", "acme", "app", ForgeId.Bitbucket, {}],
    ["https://git.example.org/acme/app.git", "git.example.org", "acme", "app", null, {}],
  ])("%s", (url, host, owner, repo, forge, extra) => {
    expect(parseRemoteUrl(url)).toMatchObject({ host, owner, repo, forge, ...extra });
  });

  test.each(["", "not a url", "/srv/repos/app.git", "C:\\work\\app", "C:/work/app", "https://github.com/onlyowner", "file:///x/y/z"])("%j is unparseable", (url) => {
    expect(parseRemoteUrl(url)).toBeNull();
  });

  test("a credential is never kept", () => {
    expect(JSON.stringify(parseRemoteUrl("https://user:secret@github.com/acme/app.git"))).not.toContain("secret");
  });
});

describe("forgeOf", () => {
  test.each<[host: string, forge: ForgeId | null]>([
    ["github.com", ForgeId.Github],
    ["GitHub.com", ForgeId.Github],
    ["acme.ghe.com", ForgeId.Github],
    ["gitlab.com", ForgeId.Gitlab],
    ["gitlab.internal.corp", ForgeId.Gitlab],
    ["bitbucket.org", ForgeId.Bitbucket],
    ["example.com", null],
    ["notgithub.com", null],
  ])("%s", (host, forge) => {
    expect(forgeOf(host)).toBe(forge);
  });
});

describe("readRemotes", () => {
  test("origin comes first and a credential is dropped from the url", () => {
    const run = () => "remote.upstream.url git@github.com:up/app.git\nremote.origin.url https://u:p@github.com/acme/app.git";
    const remotes = readRemotes("/x", run);
    expect(remotes.map((remote) => remote.name)).toEqual(["origin", "upstream"]);
    expect(remotes[0]?.url).toBe("https://github.com/acme/app.git");
    expect(remotes[0]?.parsed?.owner).toBe("acme");
  });

  test("a repo without remotes gives an empty list", () => {
    const run = () => {
      throw new GitError("git config failed: exit 1", []);
    };
    expect(readRemotes("/x", run)).toEqual([]);
  });
});
