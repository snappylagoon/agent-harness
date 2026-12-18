import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_DICTATION_MODEL, SpeechDestination, SpeechEarly, SpeechModelState, SpeechVad } from "@agent-harness/core/Speech";
import type { Localization } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";

import { useClient, useConnection } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { CapabilityKind, decideDictationCapability, type DictationCapability } from "../dictation/Capability";
import { browserDictationEnv, gatherDictationFacts, osFromEnv, type DictationEnv } from "../dictation/CaptureFacts";
import { DictationErrorReason } from "../dictation/DictationState";
import { dictationErrorText, unavailableReasonText } from "../dictation/Messages";
import { ModelDownloadFailure, ModelDownloadPhase, canCancelDownload, canDownload, canRetryDownload, initialModelDownload } from "../dictation/ModelDownloadState";
import type { ModelDownloadState } from "../dictation/ModelDownloadState";
import { nativeCaptureAvailable } from "../dictation/NativeAudioSource";
import { ShortcutBehaviour } from "../dictation/Shortcut";
import { VOICE_LANGUAGES, VOICE_LANGUAGE_AUTO, setVoicePrefs, useVoicePrefs } from "../dictation/VoicePrefs";
import { tauriBridge } from "../dictation/useDictation";
import { DICTATION_CHORD } from "../layout/Keymap";
import { withDefaultText } from "../../lib/Defaults";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { TranscriptionPickerKind, isLocalAddress, localModelId, defaultMicrophoneName, microphoneChoices, sizeText, syncModelDownload, transcriptionPicker, type MicrophoneChoice } from "./VoiceModel";

// Settings > Voice: whether dictation can run here, the consent text, the model (download, progress, cancel, retry), the language, the microphone and the
// shortcut. The model status is the composer's own query (`keys.speech.status`, one raw shape); the download machine is moved by what that status says.
// Nothing is downloaded or recorded by opening this page: Download is the only call that carries consent, and the microphone list asks for no permission.

type Translate = Localization["t"];

export interface VoiceTabDeps {
  /** The environment facts (tests replace them). Default: this browser, and the shell's native capture when there is one. */
  env?: Omit<DictationEnv, "speechStatus">;
  /** The audio inputs (default: `navigator.mediaDevices.enumerateDevices`). */
  listDevices?: () => Promise<readonly { kind: string; deviceId: string; label: string }[]>;
  /** How often the status is read while a download runs. */
  pollMs?: number;
}

const POLL_MS = 1000;

async function browserDevices(): Promise<readonly { kind: string; deviceId: string; label: string }[]> {
  if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.enumerateDevices !== "function") return [];
  return navigator.mediaDevices.enumerateDevices();
}

function destinationText(t: Translate, destination: string, address: string): string {
  switch (destination) {
    case SpeechDestination.Remote: return t("app.voice.destinationRemote", { address });
    case SpeechDestination.RemoteNeedsConsent: return t("app.voice.destinationRemoteNeedsConsent", { address });
    default: return t("app.voice.destinationLocal");
  }
}

function failureText(t: Translate, reason: ModelDownloadFailure): string {
  switch (reason) {
    case ModelDownloadFailure.Network: return t("app.voice.failedNetwork");
    case ModelDownloadFailure.Checksum: return t("app.voice.failedChecksum");
    case ModelDownloadFailure.DiskFull: return t("app.voice.failedDiskFull");
    default: return t("app.voice.failedUnknown");
  }
}

const languageName = (code: string): string => {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

export function VoiceTab({ deps }: { deps?: VoiceTabDeps }) {
  const { engine } = useLocalization();
  const t = engine.t;
  const client = useClient();
  const ai = useConnection().ai;
  const queryClient = useQueryClient();
  const prefs = useVoicePrefs();
  const pollMs = deps?.pollMs ?? POLL_MS;

  const address = prefs.model;
  const status = useQuery({
    queryKey: keys.speech.status(address),
    queryFn: () => client.speech.status({ model: address }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval: (query) => (query.state.data?.modelState.state === SpeechModelState.Downloading ? pollMs : false),
  });
  const raw = status.data;
  const listed = useQuery({ queryKey: keys.transcriptionModels, queryFn: async () => (ai === undefined ? { data: [] } : (await ai.transcriptions.models()).data), staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
  const picker = transcriptionPicker({ listed: listed.data?.data, failed: listed.isError }, DEFAULT_DICTATION_MODEL, address);
  const modelId = isLocalAddress(address) ? localModelId(address) : undefined;

  // The download machine, moved by what the host says; the render uses the synced value so there is no frame with a stale phase.
  const [stored, setStored] = useState<ModelDownloadState>(initialModelDownload);
  const model = raw === undefined ? stored : syncModelDownload(stored, raw.modelState);
  useEffect(() => {
    if (raw !== undefined) setStored((previous) => syncModelDownload(previous, raw.modelState));
  }, [raw]);

  const [capability, setCapability] = useState<DictationCapability | null>(null);
  const [os, setOs] = useState<ReturnType<typeof osFromEnv>>("other");
  useEffect(() => {
    if (raw === undefined) return;
    let cancelled = false;
    void (async () => {
      const bridge = deps?.env === undefined ? await tauriBridge() : null;
      const base = deps?.env ?? browserDictationEnv(async () => raw, bridge === null ? undefined : () => nativeCaptureAvailable(bridge.invoke));
      const env: DictationEnv = { ...base, speechStatus: async () => raw };
      const facts = await gatherDictationFacts(env);
      if (cancelled) return;
      setOs(facts.os);
      setCapability(decideDictationCapability(facts));
    })();
    return () => {
      cancelled = true;
    };
  }, [raw, deps?.env]);

  const [devices, setDevices] = useState<readonly MicrophoneChoice[]>([]);
  const [defaultMicrophone, setDefaultMicrophone] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (deps?.listDevices ?? browserDevices)()
      .then((all) => {
        if (!cancelled) {
          setDevices(microphoneChoices(all));
          setDefaultMicrophone(defaultMicrophoneName(all));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [deps?.listDevices]);

  const [refused, setRefused] = useState(false);
  async function act(call: () => Promise<unknown>): Promise<void> {
    setRefused(false);
    try {
      await call();
    } catch {
      setRefused(true);
    }
    await queryClient.invalidateQueries({ queryKey: keys.speech.all });
  }

  const hostAvailable = raw?.availability.available === true;
  const capabilityText = capability === null ? null
    : capability.kind === CapabilityKind.Web ? t("app.voice.availableWeb")
    : capability.kind === CapabilityKind.Native ? t("app.voice.availableNative")
    : unavailableReasonText(t, capability.reason);

  return (
    <div className="flex flex-col gap-8" aria-label={t("app.voice.title")} role="region">
      <SettingsCategory title={t("app.voice.availabilityTitle")}>
        <SettingsGroup>
          <div className="flex flex-col gap-2 px-4 py-3 text-sm">
            {status.isError ? <p role="alert">{t("app.voice.statusFailed")}</p> : null}
            {raw === undefined && !status.isError ? <p role="status">{t("app.voice.checking")}</p> : null}
            {raw !== undefined && !hostAvailable ? (
              <p role="alert">{raw.availability.reason === null ? t("app.voice.hostUnavailableNoReason") : t("app.voice.hostUnavailable", { reason: raw.availability.reason })}</p>
            ) : null}
            {capabilityText === null ? null : <p role="status" data-capability={capability?.kind}>{capabilityText}</p>}
            <p className="text-muted-foreground"><span className="font-medium">{t("app.voice.micGuidanceTitle")}: </span>{dictationErrorText(t, DictationErrorReason.Microphone, os)}</p>
          </div>
        </SettingsGroup>
      </SettingsCategory>

      <SettingsCategory title={t("app.voice.consentTitle")}>
        <SettingsGroup>
          <p className="px-4 py-3 text-sm">{t("app.voice.consentBody")}</p>
        </SettingsGroup>
      </SettingsCategory>

      <SettingsCategory title={t("app.voice.transcriptionTitle")}>
        <SettingsGroup>
          <SettingsRow label={t("app.voice.transcriptionModel")} htmlFor="voice-model" description={t("app.voice.transcriptionModelHelp")}>
            {picker.kind === TranscriptionPickerKind.Ready ? (
              <select id="voice-model" value={address} onChange={(event) => setVoicePrefs({ model: event.target.value })} className="h-(--chrome-control-height) max-w-full rounded-md border bg-background px-2 text-sm">
                {picker.choices.map((choice) => <option key={choice.address} value={choice.address}>{choice.available ? (choice.address === DEFAULT_DICTATION_MODEL ? withDefaultText(choice.label) : choice.label) : t("app.voice.transcriptionUnavailable", { name: choice.label })}</option>)}
              </select>
            ) : (
              <span id="voice-model" role="status" className="text-sm">{picker.kind === TranscriptionPickerKind.Loading ? t("app.voice.transcriptionModelsLoading") : picker.kind === TranscriptionPickerKind.None ? t("app.voice.transcriptionModelsNone") : t("app.voice.transcriptionModelsFailed", { reason: listed.error instanceof Error ? listed.error.message : String(listed.error) })}</span>
            )}
          </SettingsRow>
          <div className="flex flex-col gap-2 px-4 py-3 text-sm" data-destination={raw?.destination.state}>
            {raw === undefined ? null : <p role="status">{destinationText(t, raw.destination.state, raw.destination.model)}</p>}
            {refused ? <p role="alert">{t("app.voice.actionFailed")}</p> : null}
            {raw?.destination.state === SpeechDestination.RemoteNeedsConsent ? <div className="flex gap-2"><Button onClick={() => void act(() => client.speech.consent({ model: address, granted: true }))}>{t("app.voice.allow")}</Button></div> : null}
            {raw?.destination.state === SpeechDestination.Remote ? <div className="flex gap-2"><Button variant="outline" onClick={() => void act(() => client.speech.consent({ model: address, granted: false }))}>{t("app.voice.withdraw")}</Button></div> : null}
          </div>
        </SettingsGroup>
      </SettingsCategory>

      {raw === undefined || raw.destination.state !== SpeechDestination.Local ? null : (
        <SettingsCategory title={t("app.voice.modelTitle")}>
          <SettingsGroup>
            <SettingsRow label={t("app.voice.modelName")}><span className="text-sm">{raw.model.name}</span></SettingsRow>
            <SettingsRow label={t("app.voice.modelSize")}><span className="text-sm">{sizeText(raw.model.sizeBytes)}</span></SettingsRow>
            <SettingsRow label={t("app.voice.modelLicence")}><span className="text-sm">{raw.model.licence}</span></SettingsRow>
            <SettingsRow label={t("app.voice.modelSource")}><span className="min-w-0 truncate text-sm" title={raw.model.sourceUrl}>{raw.model.sourceUrl}</span></SettingsRow>
            <div className="flex flex-col gap-2 px-4 py-3 text-sm" data-model-phase={model.phase}>
              {model.phase === ModelDownloadPhase.NotDownloaded ? <p>{t("app.voice.modelNotDownloaded")}</p> : null}
              {model.phase === ModelDownloadPhase.Ready ? <p>{t("app.voice.modelReady")}</p> : null}
              {model.phase === ModelDownloadPhase.Failed ? <p role="alert">{failureText(t, model.reason)}</p> : null}
              {model.phase === ModelDownloadPhase.Downloading ? (
                <>
                  <p role="status">{t("app.voice.modelDownloading", { percent: Math.round(model.percent) })}</p>
                  <Progress value={model.percent} aria-label={t("app.voice.modelTitle")} />
                </>
              ) : null}
              <div className="flex gap-2">
                {canDownload(model) ? <Button disabled={!hostAvailable} onClick={() => void act(() => client.speech.download({ consent: true, ...(modelId === undefined ? {} : { modelId }) }))}>{t("app.voice.download", { size: sizeText(raw.model.sizeBytes) })}</Button> : null}
                {canRetryDownload(model) ? <Button disabled={!hostAvailable} onClick={() => void act(() => client.speech.download({ consent: true, ...(modelId === undefined ? {} : { modelId }) }))}>{t("app.voice.retry")}</Button> : null}
                {canCancelDownload(model) ? <Button variant="outline" onClick={() => void act(() => client.speech.downloadCancel(modelId === undefined ? undefined : { modelId }))}>{t("app.voice.cancel")}</Button> : null}
              </div>
            </div>
          </SettingsGroup>
        </SettingsCategory>
      )}

      <SettingsCategory title={t("app.voice.preferencesTitle")}>
        <SettingsGroup>
          <SettingsRow label={t("app.voice.language")} htmlFor="voice-language" description={t("app.voice.languageHelp")}>
            <select id="voice-language" value={prefs.language} onChange={(event) => setVoicePrefs({ language: event.target.value as typeof prefs.language })} className="h-(--chrome-control-height) max-w-full rounded-md border bg-background px-2 text-sm">
              {VOICE_LANGUAGES.map((code) => <option key={code} value={code}>{code === VOICE_LANGUAGE_AUTO ? t("app.voice.languageAuto") : languageName(code)}</option>)}
            </select>
          </SettingsRow>
          <SettingsRow label={t("app.voice.microphone")} htmlFor="voice-microphone" description={t("app.voice.microphoneHelp")}>
            <select id="voice-microphone" value={prefs.deviceId ?? ""} onChange={(event) => setVoicePrefs({ deviceId: event.target.value === "" ? null : event.target.value })} className="h-(--chrome-control-height) max-w-full rounded-md border bg-background px-2 text-sm">
              <option value="">{defaultMicrophone === null ? t("app.voice.microphoneDefault") : withDefaultText(defaultMicrophone)}</option>
              {devices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label === "" ? t("app.voice.microphoneNumbered", { number: index + 1 }) : device.label}</option>)}
              {prefs.deviceId !== null && !devices.some((device) => device.deviceId === prefs.deviceId) ? <option value={prefs.deviceId}>{t("app.voice.microphoneMissing")}</option> : null}
            </select>
          </SettingsRow>
          <SettingsRow label={t("app.voice.liveText")} htmlFor="voice-live-text" description={t("app.voice.liveTextHelp")}>
            <Switch id="voice-live-text" checked={prefs.liveText} onCheckedChange={(checked) => setVoicePrefs({ liveText: checked })} aria-label={t("app.voice.liveText")} />
          </SettingsRow>
          <SettingsRow label={t("app.voice.vad")} htmlFor="voice-vad" description={t("app.voice.vadHelp")}>
            <select id="voice-vad" value={prefs.vad} onChange={(event) => setVoicePrefs({ vad: event.target.value as SpeechVad })} className="h-(--chrome-control-height) max-w-full rounded-md border bg-background px-2 text-sm">
              <option value={SpeechVad.Energy}>{t("app.voice.vadEnergy")}</option>
              <option value={SpeechVad.Adaptive}>{t("app.voice.vadAdaptive")}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t("app.voice.early")} htmlFor="voice-early" description={t("app.voice.earlyHelp")}>
            <select id="voice-early" value={prefs.early} onChange={(event) => setVoicePrefs({ early: event.target.value as SpeechEarly })} className="h-(--chrome-control-height) max-w-full rounded-md border bg-background px-2 text-sm">
              <option value={SpeechEarly.Auto}>{t("app.voice.earlyAuto")}</option>
              <option value={SpeechEarly.Off}>{t("app.voice.earlyOff")}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t("app.voice.shortcut", { chord: DICTATION_CHORD })}>
            <div role="radiogroup" aria-label={t("app.voice.shortcut", { chord: DICTATION_CHORD })} className="flex flex-col gap-1 text-sm">
              {([
                [ShortcutBehaviour.Auto, t("app.voice.shortcutAuto")],
                [ShortcutBehaviour.Toggle, t("app.voice.shortcutToggle")],
                [ShortcutBehaviour.PushToTalk, t("app.voice.shortcutPushToTalk")],
              ] as const).map(([value, label]) => (
                <label key={value} className="flex min-h-(--chrome-control-height) items-center gap-2">
                  <input type="radio" name="voice-shortcut" value={value} checked={prefs.shortcutMode === value} onChange={() => setVoicePrefs({ shortcutMode: value })} />
                  {label}
                </label>
              ))}
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsCategory>
    </div>
  );
}
