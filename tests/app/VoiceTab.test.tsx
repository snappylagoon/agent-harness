import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { choosePopupOption, cleanup, fireEvent, pressTab, render, waitFor, within } from "./Dom";

import type { AiClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEFAULT_DICTATION_MODEL } from "@agent-harness/core/Speech";
import { currentVoicePrefs, resetVoicePrefs, setVoicePrefs } from "@agent-harness/app/features/dictation/VoicePrefs";
import { TranscriptionPickerKind, transcriptionPicker } from "@agent-harness/app/features/settings/VoiceModel";
import { VoiceTab, type VoiceTabDeps } from "@agent-harness/app/features/settings/VoiceTab";


const WINDOWS = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", hasGetUserMedia: true, hasAudioWorklet: true, isSecureContext: true };
const ENV: NonNullable<VoiceTabDeps["env"]> = WINDOWS;

beforeEach(() => {
  resetVoicePrefs();
  setVoicePrefs({ model: DEFAULT_DICTATION_MODEL }, null);
});
afterEach(cleanup);

type Client = ReturnType<typeof createDemoBackend>["client"];
type Status = Awaited<ReturnType<Client["speech"]["status"]>>;

const LISTED = [{ id: "openai:whisper-1", name: "OpenAI Whisper" }, { id: "local:whisper-base", name: "Whisper base" }, { id: "local:parakeet-tdt-v3", name: "Parakeet TDT v3" }, { id: "local:whisper-tiny", name: "Whisper Tiny" }];
const REMOTE = "openai:whisper-1";

function world(options: { env?: Partial<typeof WINDOWS>; override?: (status: Status) => Status } = {}) {
  const demo = createDemoBackend({ validate: true });
  const calls: string[] = [];
  const speech = demo.client.speech;
  const client = {
    ...demo.client,
    speech: {
      ...speech,
      status: async (input?: { model?: string }) => { const status = await speech.status(input); return options.override?.(status) ?? status; },
      download: async (input: { consent: true; modelId?: string }) => { calls.push(input.modelId === undefined ? "download" : `download ${input.modelId}`); return speech.download(input); },
      downloadCancel: async (input?: { modelId?: string }) => { calls.push("cancel"); return speech.downloadCancel(input); },
      consent: async (input: { model: string; granted: boolean }) => { calls.push(`consent ${input.granted}`); return speech.consent(input); },
    },
  } as unknown as Client;
  const ai = { transcriptions: { models: async () => ({ data: { data: LISTED }, generationId: null, requestId: null }) } } as unknown as AiClient;
  const deps: VoiceTabDeps = { env: { ...ENV, ...options.env }, listDevices: async () => [{ kind: "audioinput", deviceId: "mic-1", label: "" }], pollMs: 60_000 };
  const view = render(
    <ClientProvider value={{ client, ai, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <VoiceTab deps={deps} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  const phase = () => document.querySelector("[data-model-phase]")?.getAttribute("data-model-phase") ?? null;
  return { view, calls, phase, until: (want: string) => waitFor(() => expect(phase()).toBe(want)) };
}

describe("the model", () => {
  test("not downloaded: the consent and the model facts show, and nothing is downloaded before the click", async () => {
    const w = world();
    await w.until("not_downloaded");
    expect(w.view.getByText(/no audio leaves it/)).toBeTruthy();
    expect(w.view.getAllByText("Parakeet TDT v3").length).toBeGreaterThan(0);
    expect(w.view.getByText("CC-BY-4.0")).toBeTruthy();
    expect(w.view.getByRole("button", { name: /^Download/ })).toBeTruthy();
    await new Promise((done) => setTimeout(done, 50));
    expect(w.calls).toEqual([]);
  });

  test("Download starts it with progress, and Cancel returns to not downloaded", async () => {
    const w = world();
    await w.until("not_downloaded");
    fireEvent.click(w.view.getByRole("button", { name: /^Download/ }));
    await w.until("downloading");
    expect(w.calls).toEqual(["download parakeet-tdt-v3"]);
    await waitFor(() => expect(w.view.getByText("Downloading the model, 50%")).toBeTruthy());
    fireEvent.click(w.view.getByRole("button", { name: "Cancel download" }));
    await w.until("not_downloaded");
    expect(w.calls).toEqual(["download parakeet-tdt-v3", "cancel"]);
  });

  test("a failed download shows its text and Retry downloads again", async () => {
    let failed = true;
    const w = world({
      override: (status) => (failed ? { ...status, modelState: { state: "failed", percent: null, error: "speech_download_failed", reason: "network" } } : status),
    });
    await w.until("failed");
    expect(w.view.getByText("The download failed. Check your connection and try again.")).toBeTruthy();
    failed = false;
    fireEvent.click(w.view.getByRole("button", { name: "Retry download" }));
    await w.until("downloading");
    expect(w.calls).toEqual(["download parakeet-tdt-v3"]);
  });
});

describe("the transcription model", () => {
  test.each([
    { name: "local entries come first, the default first among them", listed: LISTED, chosen: DEFAULT_DICTATION_MODEL, want: ["local:parakeet-tdt-v3", "local:whisper-base", "local:whisper-tiny", "openai:whisper-1"] },
    { name: "a chosen address the host does not list is added last, unavailable", listed: LISTED, chosen: "other:gone", want: ["local:parakeet-tdt-v3", "local:whisper-base", "local:whisper-tiny", "openai:whisper-1", "other:gone"] },
  ])("$name", ({ listed, chosen, want }) => {
    const picker = transcriptionPicker({ listed, failed: false }, DEFAULT_DICTATION_MODEL, chosen);
    expect(picker.kind).toBe(TranscriptionPickerKind.Ready);
    expect(picker.kind === TranscriptionPickerKind.Ready ? picker.choices.map((choice) => choice.address) : []).toEqual([...want]);
    expect(picker.kind === TranscriptionPickerKind.Ready ? picker.choices.filter((choice) => !choice.available).map((choice) => choice.address) : []).toEqual(chosen === "other:gone" ? [chosen] : []);
  });

  test.each([
    { name: "a request that runs shows no option", request: { listed: undefined, failed: false }, kind: TranscriptionPickerKind.Loading },
    { name: "a failed request shows no option and does not invent the default", request: { listed: undefined, failed: true }, kind: TranscriptionPickerKind.Failed },
    { name: "an empty list shows no option and does not invent the default", request: { listed: [], failed: false }, kind: TranscriptionPickerKind.None },
  ])("$name", ({ request, kind }) => {
    expect(transcriptionPicker(request, DEFAULT_DICTATION_MODEL, DEFAULT_DICTATION_MODEL)).toEqual({ kind });
  });

  test("a listed model that is not downloaded shows its facts and a Download that asks for that model", async () => {
    setVoicePrefs({ model: "local:whisper-large-v3-turbo" }, null);
    const w = world();
    await w.until("not_downloaded");
    expect(w.view.getByText("Whisper Large v3 Turbo")).toBeTruthy();
    fireEvent.click(w.view.getByRole("button", { name: /^Download/ }));
    await w.until("downloading");
    expect(w.calls).toEqual(["download whisper-large-v3-turbo"]);
  });

  test("the picker lists the host's models and the local one says the audio stays here", async () => {
    const w = world();
    const picker = await w.view.findByRole("combobox", { name: "Transcription model" });
    pressTab(picker);
    await waitFor(() => expect(within(w.view.getByRole("listbox")).getByRole("option", { name: "OpenAI Whisper" })).toBeTruthy());
    await waitFor(() => expect(w.view.getByText("Your audio stays on this device.")).toBeTruthy());
    expect(w.phase()).toBe("not_downloaded");
  });

  test("a remote model says where the audio goes, hides the download and asks for consent", async () => {
    setVoicePrefs({ model: REMOTE }, null);
    const w = world();
    await waitFor(() => expect(w.view.getByText(`Your audio goes to ${REMOTE}, which is not on this device. Nothing is sent until you allow it.`)).toBeTruthy());
    expect(w.phase()).toBeNull();
  });

  test("Allow gives consent and Withdraw takes it back", async () => {
    setVoicePrefs({ model: REMOTE }, null);
    const w = world();
    fireEvent.click(await w.view.findByRole("button", { name: "Allow audio to go to this model" }));
    await waitFor(() => expect(w.view.getByText(`Your audio goes to ${REMOTE}, which is not on this device.`)).toBeTruthy());
    fireEvent.click(await w.view.findByRole("button", { name: "Withdraw permission" }));
    await waitFor(() => expect(w.view.getByRole("button", { name: "Allow audio to go to this model" })).toBeTruthy());
    expect(w.calls).toEqual(["consent true", "consent false"]);
  });
});

describe("availability", () => {
  test("the host without an engine shows its reason and the model cannot be downloaded", async () => {
    const w = world({ override: (status) => ({ ...status, availability: { ...status.availability, available: false, reason: "No engine for win32 arm64" } }) });
    await waitFor(() => expect(w.view.getByText("The host cannot dictate on this device: No engine for win32 arm64")).toBeTruthy());
    expect((w.view.getByRole("button", { name: /^Download/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  test.each([
    { name: "no microphone api", env: { hasGetUserMedia: false }, text: "This app cannot capture the microphone here." },
    { name: "an insecure page", env: { isSecureContext: false }, text: "The microphone needs a secure connection (HTTPS or localhost)." },
    { name: "an unsupported platform", env: { userAgent: "Mozilla/5.0 (iPhone)", platform: "iPhone" }, text: "Dictation is not supported on this platform." },
  ])("$name shows the capability reason", async ({ env, text }) => {
    const w = world({ env });
    await waitFor(() => expect(w.view.getByText(text)).toBeTruthy());
  });

  test("an available page says which capture it uses and gives the microphone guidance of the OS", async () => {
    const w = world();
    await waitFor(() => expect(w.view.getByText("Dictation is available (web capture).")).toBeTruthy());
    expect(w.view.getByText(/Windows Settings/)).toBeTruthy();
  });
});

describe("preferences", () => {
  test("the microphone list numbers unnamed devices and the shortcut shows its chord", async () => {
    const w = world();
    await w.until("not_downloaded");
    const mic = await w.view.findByRole("combobox", { name: "Microphone" });
    pressTab(mic);
    const popup = await w.view.findByRole("listbox");
    await waitFor(() => expect(within(popup).getByRole("option", { name: "Microphone 1" })).toBeTruthy());
    expect(within(popup).getByRole("option", { name: "System default" })).toBeTruthy();
    expect(w.view.getByRole("radiogroup", { name: "Shortcut (Ctrl+Alt+V)" })).toBeTruthy();
  });

  test("choosing the push to talk mode checks it", async () => {
    const w = world();
    const radio = (await w.view.findByLabelText("Hold to talk, release to stop")) as HTMLInputElement;
    fireEvent.click(radio);
    await waitFor(() => expect(radio.checked).toBe(true));
  });

  test("the insert while speaking switch is on by default and turns the live text preference off and on", async () => {
    const w = world();
    const toggle = await w.view.findByRole("switch", { name: "Insert text while speaking" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(currentVoicePrefs().liveText).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(currentVoicePrefs().liveText).toBe(true));
  });

  test("the speech detector choice updates the vad preference", async () => {
    const w = world();
    const select = await w.view.findByRole("combobox", { name: "Speech detector" });
    expect(select.textContent).toContain("Fixed level");
    await choosePopupOption(select, "Adapts to room noise");
    await waitFor(() => expect(currentVoicePrefs().vad).toBe("adaptive"));
  });

  test("the early transcription choice updates the early preference and the page says it is local only", async () => {
    const w = world();
    const select = await w.view.findByRole("combobox", { name: "Early transcription" });
    expect(select.textContent).toContain("Automatic");
    await choosePopupOption(select, "Off");
    await waitFor(() => expect(currentVoicePrefs().early).toBe("off"));
    expect(w.view.getByText(/Local models only/)).toBeTruthy();
  });
});
