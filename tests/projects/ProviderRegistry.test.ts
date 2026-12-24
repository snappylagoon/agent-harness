import { describe, expect, test } from "bun:test";

import { ProviderId } from "@agent-harness/core";
import { GITHUB_CAPABILITIES } from "@agent-harness/plugin-projects/ProviderTypes";
import { GithubChangeRequestProvider } from "@agent-harness/plugin-projects/GithubChangeRequestProvider";
import { ProviderRegistry, cacheKey } from "@agent-harness/plugin-projects/ProviderRegistry";
import { PROVIDER_CAPABILITY_KEYS } from "@agent-harness/core";
import { GhCliForgeAdapter } from "@agent-harness/plugin-projects/GhCliForgeAdapter";

import { FAKE_CAPABILITIES, FakeProvider } from "./helpers/FakeProvider";

const github = new GithubChangeRequestProvider(new GhCliForgeAdapter());
const linear = new FakeProvider(ProviderId.Linear);
const registry = new ProviderRegistry().register({ changeRequests: github, hosts: ["github.com"] }).register({ changeRequests: linear, tracker: linear, hosts: ["linear.app"] });

describe("ProviderRegistry", () => {
  test.each([
    ["github.com", ProviderId.Github],
    ["GitHub.com", ProviderId.Github],
    ["linear.app", ProviderId.Linear],
    ["unknown.example", null],
  ])("host %s resolves change requests to %s", (host, expected) => {
    expect(registry.resolveChangeRequests(host)?.id ?? null).toBe(expected);
  });

  test.each([
    ["setting wins over the host", { provider: ProviderId.Linear, host: "linear.app", project: "ENG" }, "github.com", ProviderId.Linear],
    ["host tracker without a setting", null, "linear.app", ProviderId.Linear],
    ["host without a tracker", null, "github.com", null],
    ["unknown host", null, "unknown.example", null],
    ["no host and no setting", undefined, undefined, null],
    ["setting for an unregistered tracker", { provider: ProviderId.Jira, host: "x", project: "P" }, "linear.app", null],
  ])("tracker: %s", (_name, setting, host, expected) => {
    expect(registry.resolveTracker(setting, host)?.id ?? null).toBe(expected);
  });

  test("a registration with nothing to serve throws", () => {
    expect(() => new ProviderRegistry().register({})).toThrow();
  });

  test("cache keys differ per host, provider and repo", () => {
    const keys = [cacheKey(ProviderId.Github, "github.com", "a/b"), cacheKey(ProviderId.Github, "corp.ghe.com", "a/b"), cacheKey(ProviderId.Gitlab, "github.com", "a/b"), cacheKey(ProviderId.Github, "github.com", "a/c")];
    expect(new Set(keys).size).toBe(keys.length);
    expect(cacheKey(ProviderId.Github, "GitHub.com", "a/b")).toBe(keys[0]!);
  });
});

describe("capabilities", () => {
  test.each([
    ["github", GITHUB_CAPABILITIES],
    ["fake", FAKE_CAPABILITIES],
  ])("%s declares every key as a boolean", (_name, caps) => {
    expect(Object.keys(caps).sort()).toEqual([...PROVIDER_CAPABILITY_KEYS].sort());
  });

  test("github: no issue write, checks and threads on", () => {
    expect(GITHUB_CAPABILITIES).toMatchObject({ checks: true, reviewThreads: true, issueComment: false, issueTransition: false });
  });

  test("the gh adapter declares the github capabilities", () => {
    expect(new GhCliForgeAdapter().capabilities).toBe(GITHUB_CAPABILITIES);
  });

  test("the fake has no checks, threads, stack or resolve", () => {
    expect(FAKE_CAPABILITIES).toMatchObject({ checks: false, reviewThreads: false, stack: false, resolveThread: false });
  });
});
