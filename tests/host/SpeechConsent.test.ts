import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConsentStore } from "@agent-harness/host/speech/Consent";
import { SpeechDestination, isLocalAddress, speechDestination } from "@agent-harness/host/speech/Destination";

const dir = mkdtempSync(join(tmpdir(), "speech-consent-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ConsentStore", () => {
  test("grant persists and a new store reads it; revoke persists too", () => {
    const store = new ConsentStore(dir);
    store.grant("openai:whisper-1");
    expect(new ConsentStore(dir).has("openai:whisper-1")).toBe(true);
    store.revoke("openai:whisper-1");
    expect(store.has("openai:whisper-1")).toBe(false);
    expect(new ConsentStore(dir).has("openai:whisper-1")).toBe(false);
  });

  test("without a data folder it is in memory", () => {
    const store = new ConsentStore();
    store.grant("a:b");
    expect(store.has("a:b")).toBe(true);
    expect(new ConsentStore().has("a:b")).toBe(false);
  });

  test("a damaged file counts as no consent", () => {
    const other = join(dir, "damaged");
    mkdirSync(join(other, "speech"), { recursive: true });
    writeFileSync(join(other, "speech", "consent.json"), "{not json");
    expect(new ConsentStore(other).has("a:b")).toBe(false);
  });
});

describe("destination", () => {
  test.each([
    { local: true, consented: false, state: SpeechDestination.Local },
    { local: true, consented: true, state: SpeechDestination.Local },
    { local: false, consented: false, state: SpeechDestination.RemoteNeedsConsent },
    { local: false, consented: true, state: SpeechDestination.Remote },
  ])("local $local, consented $consented is $state", ({ local, consented, state }) => {
    expect(speechDestination({ local, consented })).toBe(state);
  });

  test.each([
    { address: "local:whisper-tiny", local: true },
    { address: "openai:whisper-1", local: false },
  ])("$address local: $local", ({ address, local }) => {
    expect(isLocalAddress(address)).toBe(local);
  });
});
