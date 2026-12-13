import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";

import { allowList } from "../support/AllowList";
import type { AllowEntry } from "../support/AllowList";
import { GOLDEN_COSTS } from "../support/Manifest";
import type { GoldenManifest } from "../support/Manifest";
import { G23_BLOCK_ALLOW, G23_BLOCK_MANIFEST, G23_CONTEXT_MANIFEST, G23_MANIFEST, G23_STOP_MANIFEST } from "./Hooks.golden.test";
import { G22_CANCEL_ALLOW, G22_CANCEL_MANIFEST, G22_MANIFEST, G22_QUEUE_MANIFEST, G22_STEER_MANIFEST } from "./Steering.golden.test";

/** `defineManifest` validates the manifests of G22 and G23 when their files load; this pins what they declare and their allow-lists. */

const MANIFESTS: readonly (readonly [string, GoldenManifest, string])[] = [
  ["G22 base", G22_MANIFEST, "G22"],
  ["G22 queue", G22_QUEUE_MANIFEST, "G22"],
  ["G22 steer", G22_STEER_MANIFEST, "G22"],
  ["G22 cancel", G22_CANCEL_MANIFEST, "G22"],
  ["G23 base", G23_MANIFEST, "G23"],
  ["G23 block", G23_BLOCK_MANIFEST, "G23"],
  ["G23 context", G23_CONTEXT_MANIFEST, "G23"],
  ["G23 stop", G23_STOP_MANIFEST, "G23"],
];

describe("G22 and G23 manifests", () => {
  test.each(MANIFESTS)("%s is a live test with a cost and an expected event", (_name, manifest, id) => {
    expect(manifest.id).toBe(id);
    expect(manifest.tier).toBe("live");
    expect(GOLDEN_COSTS).toContain(manifest.cost);
    expect(manifest.events.length).toBeGreaterThan(0);
  });

  test.each(MANIFESTS.filter(([, , id]) => id === "G23"))("%s forbids hook.failed", (_name, manifest) => {
    expect(manifest.forbidden).toContain(AiAgentEventKind.HookFailed);
  });
});

describe("allow-list entries", () => {
  const LISTS: readonly (readonly [string, readonly AllowEntry[]])[] = [
    ["G22 cancel", G22_CANCEL_ALLOW("s_1")],
    ["G23 block", G23_BLOCK_ALLOW("s_1")],
  ];

  test.each(LISTS)("%s entries are well-formed, with a reason and a session", (_name, entries) => {
    expect(entries.length).toBeGreaterThan(0);
    expect(() => allowList(entries)).not.toThrow();
    for (const entry of entries) {
      expect(entry.session).toBe("s_1");
      expect(entry.reason.length).toBeGreaterThan(10);
    }
  });
});
