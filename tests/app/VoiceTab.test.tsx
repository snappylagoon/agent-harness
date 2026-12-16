import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetVoicePrefs } from "@agent-harness/app/features/dictation/VoicePrefs";
import { VoiceTab, type VoiceTabDeps } from "@agent-harness/app/features/settings/VoiceTab";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

// Settings > Voice on the demo backend's scripted download: consent first, the download only on a click, progress, cancel, retry and the reasons.

const WINDOWS = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", hasGetUserMedia: true, hasAudioWorklet: true, isSecureContext: true };
const ENV: NonNullable<VoiceTabDeps["env"]> = WINDOWS;

beforeEach(resetVoicePrefs);
afterEach(cleanup);

type Client = ReturnType<typeof createDemoBackend>["client"];
type Status = Awaited<ReturnType<Client["speech"]["status"]>>;

function world(options: { env?: Partial<typeof WINDOWS>; override?: (status: Status) => Status } = {}) {
  const demo = createDemoBackend({ validate: true });
  const calls: string[] = [];
  const speech = demo.client.speech;
  const client = {
    ...demo.client,
    speech: {
      ...speech,
      status: async () => { const status = await speech.status(); return options.override?.(status) ?? status; },
      download: async (input: { consent: true }) => { calls.push("download"); return speech.download(input); },
      downloadCancel: async () => { calls.push("cancel"); return speech.downloadCancel(); },
    },
  } as unknown as Client;
  const deps: VoiceTabDeps = { env: { ...ENV, ...options.env }, listDevices: async () => [{ kind: "audioinput", deviceId: "mic-1", label: "" }], pollMs: 60_000 };
  const view = render(
    <ClientProvider value={{ client, mode: "demo", label: "Fixture" }}>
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
    expect(w.view.getByText("Demo speech model")).toBeTruthy();
    expect(w.view.getByText("MIT")).toBeTruthy();
    expect(w.view.getByRole("button", { name: /^Download/ })).toBeTruthy();
    await new Promise((done) => setTimeout(done, 50));
    expect(w.calls).toEqual([]);
  });

  test("Download starts it with progress, and Cancel returns to not downloaded", async () => {
    const w = world();
    await w.until("not_downloaded");
    fireEvent.click(w.view.getByRole("button", { name: /^Download/ }));
    await w.until("downloading");
    expect(w.calls).toEqual(["download"]);
    await waitFor(() => expect(w.view.getByText("Downloading the model, 50%")).toBeTruthy());
    fireEvent.click(w.view.getByRole("button", { name: "Cancel download" }));
    await w.until("not_downloaded");
    expect(w.calls).toEqual(["download", "cancel"]);
  });

  test("a failed download shows its text and Retry downloads again", async () => {
    let failed = true;
    const w = world({
      override: (status) => (failed ? { ...status, modelState: { state: "failed", percent: null, error: "speech_download_failed" } } : status),
    });
    await w.until("failed");
    expect(w.view.getByText("The download failed. Check your connection and try again.")).toBeTruthy();
    failed = false;
    fireEvent.click(w.view.getByRole("button", { name: "Retry download" }));
    await w.until("downloading");
    expect(w.calls).toEqual(["download"]);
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
    await waitFor(() => expect(w.view.getByRole("option", { name: "Microphone 1" })).toBeTruthy());
    expect(w.view.getByRole("option", { name: "System default" })).toBeTruthy();
    expect(w.view.getByRole("radiogroup", { name: "Shortcut (Ctrl+Alt+V)" })).toBeTruthy();
  });

  test("choosing the push to talk mode checks it", async () => {
    const w = world();
    const radio = (await w.view.findByLabelText("Hold to talk, release to stop")) as HTMLInputElement;
    fireEvent.click(radio);
    await waitFor(() => expect(radio.checked).toBe(true));
  });
});
