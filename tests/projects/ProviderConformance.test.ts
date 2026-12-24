import { ProviderId } from "@agent-harness/core";

import { GhCliForgeAdapter } from "@agent-harness/plugin-projects/GhCliForgeAdapter";
import type { GhRunner } from "@agent-harness/plugin-projects/GhCliForgeAdapter";
import { remoteOf } from "@agent-harness/plugin-projects/Remotes";

import { FAKE_PR, FakeProvider } from "./helpers/FakeProvider";
import { fixture } from "./helpers/Fixtures";
import { runChangeRequestConformance, runIssueTrackerConformance } from "./helpers/ProviderConformance";

const HOST = "fake.example";

for (const id of [ProviderId.Linear, ProviderId.Jira]) {
  runChangeRequestConformance(id, () => {
    const provider = new FakeProvider(id);
    return { provider, repo: { host: HOST, repo: "acme/app" }, knownNumber: FAKE_PR.number, missingNumber: 999, makeUnavailable: () => void (provider.unavailable = true) };
  });

  runIssueTrackerConformance(id, () => {
    const provider = new FakeProvider(id);
    return {
      provider,
      source: { provider: id, host: HOST, project: "FAKE" },
      knownRef: provider.issues[0]!.ref,
      missingRef: { provider: id, id: "nope", key: "FAKE-999" },
      makeUnavailable: () => void (provider.unavailable = true),
    };
  });
}

const MISSING = 999;

/** The GitHub provider over a fake gh: no real gh or git is spawned. */
function githubFixture() {
  let unavailable = false;
  const run: GhRunner = async (_exe, args) => {
    if (unavailable) return { code: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login" };
    if (args[0] === "pr") return { code: 0, stdout: fixture("pr-view-rollup.json"), stderr: "" };
    const missing = args.includes(`number=${String(MISSING)}`);
    return missing ? { code: 1, stdout: fixture("pr-detail-not-found.json"), stderr: "Could not resolve to a PullRequest with the number of 999." } : { code: 0, stdout: fixture("pr-detail.json"), stderr: "" };
  };
  const provider = new GhCliForgeAdapter({ run, git: () => "feature/x\n", remotes: () => [remoteOf("origin", "git@github.com:acme/app.git")], exists: () => true, env: () => ({ Path: "/bin" }), platform: "linux" });
  return { provider, repo: { host: "github.com", repo: "acme/app", dir: "/repo" }, knownNumber: 7, missingNumber: MISSING, makeUnavailable: () => void (unavailable = true) };
}

runChangeRequestConformance(ProviderId.Github, githubFixture);
