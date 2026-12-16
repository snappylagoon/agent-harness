import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useRef, useState } from "react";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_PHRASE } from "@agent-harness/app/demo/Speech";
import { AudioSourceErrorKind, AudioSourceKind } from "@agent-harness/app/features/dictation/AudioSource";
import type { AudioSource } from "@agent-harness/app/features/dictation/AudioSource";
import { DictationButton } from "@agent-harness/app/features/dictation/DictationButton";
import type { DictationTimers } from "@agent-harness/app/features/dictation/DictationController";
import { NO_SPEECH_CLEAR_MS } from "@agent-harness/app/features/dictation/DictationState";
import { createFakeAudioSource } from "@agent-harness/app/features/dictation/FakeAudioSource";
import { AudioSourceFailure } from "@agent-harness/app/features/dictation/SourceFailure";
import { DEFAULT_DICTATION_MODEL } from "@agent-harness/core/Speech";
import { resetVoicePrefs, setVoicePrefs } from "@agent-harness/app/features/dictation/VoicePrefs";
import { destinationUsable, useDictation, type DictationDeps } from "@agent-harness/app/features/dictation/useDictation";
import { PUSH_TO_TALK_HOLD_MS } from "@agent-harness/app/features/dictation/Shortcut";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

// The composer's microphone button on the demo backend's scripted engine and a fake audio source: states, text at the caret, the shortcut and each failure's toast.

beforeEach(() => {
  resetVoicePrefs();
  setVoicePrefs({ model: DEFAULT_DICTATION_MODEL }, null);
});
afterEach(cleanup);

const loud = () => Int16Array.from({ length: 1600 }, () => 8000);
const WINDOWS = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", hasGetUserMedia: true, hasAudioWorklet: true, isSecureContext: true };
type Problem = { text: string; action?: { label: string; onClick: () => void } };

function Harness(props: { sessionId: string; deps: DictationDeps; readOnly?: boolean; onOpenSettings?: () => void }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("hello world");
  const latest = useRef(draft);
  latest.current = draft;
  const dictation = useDictation(props.sessionId, ref, {
    draft,
    getDraft: () => latest.current,
    setDraft: (text) => { latest.current = text; setDraft(text); },
    ...(props.readOnly === undefined ? {} : { readOnly: props.readOnly }),
    ...(props.onOpenSettings === undefined ? {} : { onOpenSettings: props.onOpenSettings }),
    deps: props.deps,
  });
  return (
    <form>
      <textarea aria-label="Message" ref={ref} value={draft} onChange={(event) => setDraft(event.target.value)} />
      <DictationButton dictation={dictation} />
    </form>
  );
}

async function world(options: { download?: boolean; env?: Partial<typeof WINDOWS>; source?: AudioSource; readOnly?: boolean; consent?: string } = {}) {
  const demo = createDemoBackend({ validate: true });
  if (options.consent !== undefined) await demo.client.speech.consent({ model: options.consent, granted: true });
  if (options.download !== false) {
    await demo.client.speech.download({ consent: true });
    await demo.client.speech.status();
    await demo.client.speech.status();
  }
  const source = createFakeAudioSource(AudioSourceKind.Web);
  const problems: Problem[] = [];
  const successes: string[] = [];
  const copied: string[] = [];
  const timers: { cb: () => void; ms: number }[] = [];
  const clock = { t: 0 };
  const fakeTimers: DictationTimers = { set: (cb, ms) => (timers.push({ cb, ms }), timers.length - 1), clear: (h) => void (timers[h as number] = { cb: () => undefined, ms: -1 }) };
  const settings: string[] = [];
  const deps: DictationDeps = {
    env: { ...WINDOWS, ...options.env },
    factories: { web: () => options.source ?? source },
    notify: { problem: (text, o) => void problems.push({ text, ...(o?.action === undefined ? {} : { action: o.action }) }), success: (text) => void successes.push(text) },
    timers: fakeTimers,
    now: () => clock.t,
    clipboard: { writeText: async (text) => void copied.push(text) },
  };
  const ui = (sessionId: string) => (
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <Harness sessionId={sessionId} deps={deps} {...(options.readOnly === undefined ? {} : { readOnly: options.readOnly })} onOpenSettings={() => settings.push("open")} />
      </QueryClientProvider>
    </ClientProvider>
  );
  const view = render(ui("s1"));
  const box = view.getByLabelText("Message") as HTMLTextAreaElement;
  const button = (): HTMLElement | null => document.querySelector("[data-phase]");
  const phase = (): string | null => button()?.getAttribute("data-phase") ?? null;
  const ready = () => waitFor(() => expect(button()).not.toBeNull());
  const until = (want: string) => waitFor(() => expect(phase()).toBe(want));
  const record = async () => {
    box.setSelectionRange(5, 5);
    fireEvent.click(button()!);
    await until("listening");
    for (let i = 0; i < 3; i++) source.emitFrame(loud());
  };
  return { demo, view, ui, box, source, problems, successes, copied, timers, clock, settings, button, phase, ready, until, record };
}

describe("the button is drawn only when dictation can run", () => {
  test.each([
    { name: "no microphone api and no native capture", env: { hasGetUserMedia: false } },
    { name: "an insecure page", env: { isSecureContext: false } },
    { name: "an unsupported platform", env: { userAgent: "Mozilla/5.0 (iPhone)", platform: "iPhone" } },
  ])("hidden for $name", async ({ env }) => {
    const w = await world({ env });
    await new Promise((done) => setTimeout(done, 100));
    expect(w.button()).toBeNull();
  });

  test("drawn, idle and labelled when it can", async () => {
    const w = await world();
    await w.ready();
    expect(w.view.getByRole("button", { name: "Start dictation" })).toBeTruthy();
  });
});

const REMOTE = "openai:whisper-1";

describe("the button follows where the audio goes", () => {
  test.each([
    { name: "a local engine with a ready model", available: true, destination: "local", model: "ready", want: true },
    { name: "a local model that is not downloaded", available: true, destination: "local", model: "not_downloaded", want: false },
    { name: "a local model that is downloading", available: true, destination: "local", model: "downloading", want: false },
    { name: "a local address on a host without the engine", available: false, destination: "local", model: "ready", want: false },
    { name: "a remote model that needs consent", available: true, destination: "remote_needs_consent", model: "ready", want: false },
    { name: "a remote model that was allowed", available: false, destination: "remote", model: "not_downloaded", want: true },
  ])("$name: usable is $want", ({ available, destination, model, want }) => {
    expect(destinationUsable({ availability: { available }, modelState: { state: model }, destination: { state: destination } })).toBe(want);
  });

  test("no answer yet is not usable", () => {
    expect(destinationUsable(undefined)).toBe(false);
  });

  test("a local model that is not downloaded hides the button", async () => {
    const w = await world({ download: false });
    await new Promise((done) => setTimeout(done, 100));
    expect(w.button()).toBeNull();
  });

  test("a remote model without consent hides it", async () => {
    setVoicePrefs({ model: REMOTE }, null);
    const w = await world({ download: false });
    await new Promise((done) => setTimeout(done, 100));
    expect(w.button()).toBeNull();
  });

  test("a remote model with consent draws it without the local model", async () => {
    setVoicePrefs({ model: REMOTE }, null);
    const w = await world({ download: false, consent: REMOTE });
    await w.ready();
    expect(w.view.getByRole("button", { name: "Start dictation" })).toBeTruthy();
  });
});

describe("a recording", () => {
  test("idle, listening, stopping and the text lands at the caret", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    expect(w.view.getByRole("button", { name: "Stop dictation" }).getAttribute("aria-pressed")).toBe("true");
    expect(w.view.getByRole("button", { name: "Cancel dictation" })).toBeTruthy();
    fireEvent.click(w.view.getByRole("button", { name: "Stop dictation" }));
    await waitFor(() => expect(w.box.value).toBe(`hello ${DEMO_PHRASE} world`));
    await w.until("idle");
    expect(w.source.running).toBe(false);
  });

  test("edits during recording move the caret with them", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    fireEvent.change(w.box, { target: { value: "XXhello world" } });
    fireEvent.click(w.view.getByRole("button", { name: "Stop dictation" }));
    await waitFor(() => expect(w.box.value).toBe(`XXhello ${DEMO_PHRASE} world`));
  });

  test("a changed session sends the text to the clipboard with a toast", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    w.view.rerender(w.ui("s2"));
    fireEvent.click(w.view.getByRole("button", { name: "Stop dictation" }));
    await waitFor(() => expect(w.copied).toEqual([DEMO_PHRASE]));
    expect(w.successes).toEqual(["The text was copied to the clipboard."]);
    expect(w.box.value).toBe("hello world");
  });

  test("cancel discards the recording", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    fireEvent.click(w.view.getByRole("button", { name: "Cancel dictation" }));
    await w.until("idle");
    expect(w.box.value).toBe("hello world");
    expect(w.source.running).toBe(false);
  });

  test("a second click while stopping is refused", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    const mic = w.view.getByRole("button", { name: "Stop dictation" });
    fireEvent.click(mic);
    fireEvent.click(mic);
    await waitFor(() => expect(w.box.value).toBe(`hello ${DEMO_PHRASE} world`));
    expect(w.source.startCalls).toHaveLength(1);
  });

  test("no speech shows its message and clears after 2.5 seconds", async () => {
    const w = await world();
    await w.ready();
    w.box.setSelectionRange(5, 5);
    fireEvent.click(w.button()!);
    await w.until("listening");
    fireEvent.click(w.view.getByRole("button", { name: "Stop dictation" }));
    await w.until("error");
    expect(w.problems.map((p) => p.text)).toEqual(["No speech was heard."]);
    const timer = w.timers.find((t) => t.ms === NO_SPEECH_CLEAR_MS);
    expect(timer).toBeDefined();
    timer!.cb();
    await w.until("idle");
  });
});

describe("a failure shows its toast", () => {
  test("microphone denied names the OS settings", async () => {
    const denied = createFakeAudioSource(AudioSourceKind.Web);
    denied.start = async () => { throw new AudioSourceFailure(AudioSourceErrorKind.PermissionDenied, "denied"); };
    const w = await world({ source: denied });
    await w.ready();
    fireEvent.click(w.button()!);
    await waitFor(() => expect(w.problems).toHaveLength(1));
    expect(w.problems[0]!.text).toContain("Windows Settings");
  });

  test("a lost device interrupts the recording", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    w.source.emitError({ kind: AudioSourceErrorKind.DeviceLost, message: "gone" });
    await waitFor(() => expect(w.problems.map((p) => p.text)).toEqual(["Dictation was interrupted. Nothing was inserted."]));
    await w.until("idle");
    expect(w.box.value).toBe("hello world");
  });
});

describe("the shortcut", () => {
  const chord = { key: "v", ctrlKey: true, altKey: true };

  test("holding it is push to talk: release stops and inserts", async () => {
    const w = await world();
    await w.ready();
    w.box.setSelectionRange(5, 5);
    fireEvent.keyDown(w.box, chord);
    await w.until("listening");
    for (let i = 0; i < 3; i++) w.source.emitFrame(loud());
    w.clock.t = PUSH_TO_TALK_HOLD_MS + 100;
    fireEvent.keyUp(w.box, { key: "v" });
    await waitFor(() => expect(w.box.value).toBe(`hello ${DEMO_PHRASE} world`));
  });

  test("a quick tap toggles: the next press stops", async () => {
    const w = await world();
    await w.ready();
    w.box.setSelectionRange(5, 5);
    fireEvent.keyDown(w.box, chord);
    await w.until("listening");
    for (let i = 0; i < 3; i++) w.source.emitFrame(loud());
    fireEvent.keyUp(w.box, { key: "v" });
    expect(w.phase()).toBe("listening");
    fireEvent.keyDown(w.box, chord);
    await waitFor(() => expect(w.box.value).toBe(`hello ${DEMO_PHRASE} world`));
  });

  test("Escape cancels", async () => {
    const w = await world();
    await w.ready();
    await w.record();
    fireEvent.keyDown(w.box, { key: "Escape" });
    await w.until("idle");
    expect(w.box.value).toBe("hello world");
  });
});

test("a read-only composer cannot dictate", async () => {
  const w = await world({ readOnly: true });
  await w.ready();
  expect((w.button() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(w.box, { key: "v", ctrlKey: true, altKey: true });
  await new Promise((done) => setTimeout(done, 50));
  expect(w.source.startCalls).toHaveLength(0);
});
