import { describe, expect, test } from "bun:test";

import { CapabilityKind, UnavailableReason, type DictationCapability } from "@agent-harness/app/features/dictation/Capability";
import { decideDictationButton, DictationButtonKind as K, NO_ENGINE_BUILD_REASON, type DestinationFacts } from "@agent-harness/app/features/dictation/ButtonState";

// The decision table of the composer's microphone button: engine x model x destination x capability x status answered.

const NOT_INSTALLED = "the speech engine @x/engine was not found (looked in nowhere)";
const NO_BUILD = `${NO_ENGINE_BUILD_REASON} win32 arm64`;
const web: DictationCapability = { kind: CapabilityKind.Web };
const noEngine: DictationCapability = { kind: CapabilityKind.Unavailable, reason: UnavailableReason.NoEngineArtifact };

type Engine = "available" | "not_installed" | "no_build";
function facts(engine: Engine, model: string, destination: string, percent: number | null = null): DestinationFacts {
  return {
    availability: engine === "available" ? { available: true, reason: null } : { available: false, reason: engine === "no_build" ? NO_BUILD : NOT_INSTALLED },
    modelState: { state: model, percent },
    destination: { state: destination },
  };
}
// What the capability check says for these facts: the engine artifact is read from availability, a remote destination counts as present.
const capabilityOf = (engine: Engine, destination: string): DictationCapability => (engine === "available" || destination === "remote" ? web : noEngine);
const decide = (engine: Engine, model: string, destination: string, percent: number | null = null) =>
  decideDictationButton(facts(engine, model, destination, percent), capabilityOf(engine, destination));

describe("the button state, every combination", () => {
  const engines: Engine[] = ["available", "not_installed", "no_build"];
  const models = ["not_downloaded", "downloading", "ready", "failed"];
  const destinations = ["local", "remote_needs_consent", "remote"];
  const want = (engine: Engine, model: string, destination: string): (typeof K)[keyof typeof K] => {
    if (destination === "remote_needs_consent") return K.SetupConsent;
    if (destination === "remote") return K.Ready;
    if (engine === "no_build") return K.Hidden;
    if (engine === "not_installed") return K.SetupEngine;
    return { not_downloaded: K.SetupModel, downloading: K.SetupDownloading, ready: K.Ready, failed: K.SetupFailed }[model]!;
  };
  const cases = engines.flatMap((engine) => models.flatMap((model) => destinations.map((destination) => ({ engine, model, destination, kind: want(engine, model, destination) }))));
  test.each(cases)("engine $engine, model $model, destination $destination: $kind", ({ engine, model, destination, kind }) => {
    expect(decide(engine, model, destination).kind).toBe(kind);
  });
});

describe("the state around the table", () => {
  test("no answer from the host yet: hidden", () => {
    expect(decideDictationButton(undefined, web).kind).toBe(K.Hidden);
  });

  test("the capability is not resolved yet: hidden", () => {
    expect(decideDictationButton(facts("available", "ready", "local"), null).kind).toBe(K.Hidden);
  });

  test.each([UnavailableReason.UnsupportedPlatform, UnavailableReason.InsecureContext, UnavailableReason.NoCapturePath])("capability unavailable for %s: hidden", (reason) => {
    expect(decideDictationButton(facts("available", "not_downloaded", "local"), { kind: CapabilityKind.Unavailable, reason }).kind).toBe(K.Hidden);
  });

  test("a downloading model carries its progress", () => {
    expect(decide("available", "downloading", "local", 42)).toEqual({ kind: K.SetupDownloading, percent: 42 });
    expect(decide("available", "downloading", "local")).toEqual({ kind: K.SetupDownloading, percent: null });
  });

  test("an unknown destination is hidden", () => {
    expect(decide("available", "ready", "elsewhere").kind).toBe(K.Hidden);
  });
});
