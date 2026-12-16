// The composer's dictation, one hook: what the host and the machine can do (a capability check that hides the button), one DictationController per composer,
// the shortcut machine on the composer's keys, and the commit target that puts the text where the caret was. The reducer (DictationState.ts) owns the lifecycle;
// this file only connects it to React, the DOM and the toasts. Nothing is recorded or downloaded until the person presses record.
import { useQuery } from "@tanstack/react-query";
import { SpeechDestination, SpeechModelState } from "@agent-harness/core/Speech";
import { useLocalization } from "@agent-harness/i18n/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { keys } from "../../client/Query";
import { useClient } from "../../client/ClientProvider";
import { notifyProblem, notifySuccess } from "../../lib/Toast";
import { DICTATION_CHORD, chordOf } from "../layout/Keymap";
import { createWebAudioSource, browserWebAudioDeps } from "./WebAudioSource";
import type { DictationCapability } from "./Capability";
import { browserDictationEnv, osFromEnv, resolveDictation, type DictationEnv, type SourceFactories } from "./CaptureFacts";
import { CommitOutcome, createCommitTarget, type CommitTarget } from "./CommitTarget";
import { createDictationController, type DictationController, type DictationTimers, type DictationView, type SpeechApi } from "./DictationController";
import { DictationErrorReason, DictationPhase } from "./DictationState";
import { dictationErrorText } from "./Messages";
import { createNativeAudioSource, nativeCaptureAvailable, type Invoke, type MakeChannel } from "./NativeAudioSource";
import { currentVoicePrefs, languageForWire, useVoicePrefs } from "./VoicePrefs";
import { ShortcutEffect, ShortcutEventKind, ShortcutMode, initialShortcut, reduceShortcut, type ShortcutEvent } from "./Shortcut";

/** What a test replaces: the environment facts, the capture sources, the toasts, the timers, the clock and the clipboard. All default to the real ones. */
export interface DictationDeps {
  env?: Omit<DictationEnv, "speechStatus">;
  factories?: SourceFactories;
  notify?: DictationNotifier;
  timers?: DictationTimers;
  now?: () => number;
  clipboard?: { writeText(text: string): Promise<void> };
}

export interface DictationNotifier {
  problem(text: string, options?: { action?: { label: string; onClick: () => void }; onClose?: () => void }): void;
  success(text: string): void;
}
const defaultNotifier: DictationNotifier = { problem: notifyProblem, success: notifySuccess };

export interface UseDictationOptions {
  /** The draft (the composer's box) and the way to write it back; the hook reads the caret from the textarea. */
  draft: string;
  getDraft(): string;
  setDraft(text: string): void;
  /** Another pane has the session: dictation is off. */
  readOnly?: boolean;
  /** The Settings action of the model-missing toast. */
  onOpenSettings?: () => void;
  deps?: DictationDeps;
}

export const IDLE_VIEW: DictationView = { phase: DictationPhase.Idle, level: 0, canStart: true, canStop: false, canCancel: false, canRetry: false, error: null };

/** The part of `speech.status` the button depends on. */
export interface DestinationFacts {
  availability: { available: boolean };
  modelState: { state: string };
  destination: { state: string };
}

/**
 * Whether dictation to the chosen model can run now: the local engine is present and its model is ready, or the audio goes to a remote model the person allowed.
 * A remote model that still needs consent (given in Settings > Voice) or a local model that is not ready hides the button.
 */
export function destinationUsable(status: DestinationFacts | undefined): boolean {
  if (status === undefined) return false;
  if (status.destination.state === SpeechDestination.Remote) return true;
  return status.destination.state === SpeechDestination.Local && status.availability.available && status.modelState.state === SpeechModelState.Ready;
}

export interface DictationApi {
  /** False: the button is not drawn (the capability says unavailable, the destination is not usable yet, or the answer is not in yet). */
  available: boolean;
  capability: DictationCapability | null;
  view: DictationView;
  disabled: boolean;
  /** Idle or an error: start. Preparing or listening: stop. Anything else: refused (false). */
  toggle(): Promise<boolean>;
  cancel(): Promise<void>;
}

export async function tauriBridge(): Promise<{ invoke: Invoke; makeChannel: MakeChannel } | null> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return null;
  const core = await import("@tauri-apps/api/core");
  return { invoke: core.invoke as Invoke, makeChannel: () => new core.Channel() as unknown as ReturnType<MakeChannel> };
}

const noSubscription = (): (() => void) => () => undefined;

export function useDictation(sessionId: string | null, textareaRef: RefObject<HTMLTextAreaElement | null>, options: UseDictationOptions): DictationApi {
  const { engine } = useLocalization();
  const client = useClient();
  const model = useVoicePrefs().model;
  const status = useQuery({ queryKey: keys.speech.status(model), queryFn: () => client.speech.status({ model }), staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
  const readOnly = options.readOnly === true;

  const latest = useRef({ sessionId, options, engine });
  latest.current = { sessionId, options, engine };

  const [resolved, setResolved] = useState<{ capability: DictationCapability; controller: DictationController | null } | null>(null);
  const targetRef = useRef<CommitTarget | null>(null);
  const startedIn = useRef<string | null>(null);
  const osRef = useRef<ReturnType<typeof osFromEnv>>("other");

  // The capability, then the controller: once per composer, when the host's status is in.
  const raw = status.data;
  useEffect(() => {
    if (raw === undefined) return;
    let cancelled = false;
    let made: DictationController | null = null;
    void (async () => {
      const deps = latest.current.options.deps;
      const bridge = deps?.env === undefined ? await tauriBridge() : null;
      const base = deps?.env ?? browserDictationEnv(async () => raw, bridge === null ? undefined : () => nativeCaptureAvailable(bridge.invoke));
      // A remote destination needs no local engine: the capability check reads it as present.
      const remote = raw.destination.state === SpeechDestination.Remote;
      const env: DictationEnv = { ...base, speechStatus: async () => (remote ? { ...raw, availability: { ...raw.availability, available: true } } : raw) };
      const factories: SourceFactories = deps?.factories ?? {
        web: () => createWebAudioSource(browserWebAudioDeps()),
        ...(bridge === null ? {} : { native: () => createNativeAudioSource(bridge.invoke, bridge.makeChannel) }),
      };
      const { capability, source } = await resolveDictation(env, factories);
      if (cancelled) return;
      osRef.current = osFromEnv(env.userAgent, env.platform);
      if (source === null) {
        setResolved({ capability, controller: null });
        return;
      }
      made = createDictationController({
        speech: client.speech as unknown as SpeechApi,
        source,
        model,
        voice: () => {
          const prefs = currentVoicePrefs();
          return { language: languageForWire(prefs), deviceId: prefs.deviceId };
        },
        ...(deps?.timers === undefined ? {} : { timers: deps.timers }),
        onCommit: (text) => void place(text),
      });
      setResolved({ capability, controller: made });
    })();
    return () => {
      cancelled = true;
      void made?.dispose();
    };
    // One controller per composer and model address: it is made when the host's answer arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw === undefined, model]);

  const controller = resolved?.controller ?? null;
  const subscribe = useCallback((listener: () => void) => (controller === null ? noSubscription() : controller.subscribe(listener)), [controller]);
  const snapshot = useCallback(() => (controller === null ? IDLE_VIEW : controller.getView()), [controller]);
  const view = useSyncExternalStore(subscribe, snapshot, snapshot);

  const notify = (): DictationNotifier => latest.current.options.deps?.notify ?? defaultNotifier;

  // The commit target: the textarea's caret at the start, every edit logged, the text placed at the mapped caret (or on the clipboard).
  useEffect(() => {
    targetRef.current = createCommitTarget({
      getDraft: () => latest.current.options.getDraft(),
      setDraft: (draft, caret) => {
        latest.current.options.setDraft(draft);
        const box = textareaRef.current;
        if (box !== null) requestAnimationFrame(() => { box.focus(); box.setSelectionRange(caret, caret); });
      },
      ...(options.deps?.clipboard === undefined ? {} : { clipboard: options.deps.clipboard }),
    });
    // The target is made once; its callbacks read the latest props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (view.phase === DictationPhase.Listening || view.phase === DictationPhase.Preparing || view.phase === DictationPhase.Stopping) targetRef.current?.track(options.draft);
  }, [options.draft, view.phase]);

  async function place(text: string): Promise<void> {
    const t = latest.current.engine.t;
    const outcome = await (targetRef.current?.apply(text, latest.current.sessionId !== startedIn.current) ?? Promise.resolve(CommitOutcome.Nothing));
    if (outcome === CommitOutcome.Copied) notify().success(t("app.composer.dictationCopied"));
    else if (outcome === CommitOutcome.CopyFailed) notify().problem(t("app.composer.dictationCopyFailed"));
  }

  // One toast per failed run; the machine decides what a failure allows (Retry, or a start again).
  const notified = useRef(0);
  useEffect(() => {
    if (controller === null) return;
    const onChange = (): void => {
      const state = controller.getState();
      if (state.phase !== DictationPhase.Error || state.run === notified.current) return;
      notified.current = state.run;
      const t = latest.current.engine.t;
      const text = dictationErrorText(t, state.reason, osRef.current);
      const close = (): void => {
        const now = controller.getState();
        if (now.phase === DictationPhase.Error && now.run === state.run) controller.dismiss();
      };
      if (state.reason === DictationErrorReason.Transcription) notify().problem(text, { action: { label: t("app.composer.dictationRetry"), onClick: () => void controller.retry() }, onClose: close });
      else if (state.reason === DictationErrorReason.ModelMissing && latest.current.options.onOpenSettings !== undefined) {
        notify().problem(text, { action: { label: t("app.composer.dictationOpenSettings"), onClick: () => { latest.current.options.onOpenSettings?.(); close(); } } });
        close();
      } else {
        notify().problem(text);
        // No Retry here: a no-speech error clears itself, the others wait for the next start.
        if (state.reason !== DictationErrorReason.NoSpeech) close();
      }
    };
    // A passive effect can run after a fast start already failed (a click right after the button appears): look once now, `notified` keeps it to one toast.
    onChange();
    return controller.subscribe(onChange);
  }, [controller]);

  const begin = useCallback((): Promise<boolean> => {
    if (controller === null || !controller.getView().canStart || latest.current.options.readOnly === true) return Promise.resolve(false);
    const box = textareaRef.current;
    targetRef.current?.begin(box?.selectionStart ?? latest.current.options.getDraft().length);
    startedIn.current = latest.current.sessionId;
    return controller.start();
  }, [controller, textareaRef]);

  const toggle = useCallback(async (): Promise<boolean> => {
    if (controller === null) return false;
    const current = controller.getView();
    if (current.canStop) {
      await controller.stop();
      return true;
    }
    return begin();
  }, [controller, begin]);

  const cancel = useCallback(async (): Promise<void> => {
    await controller?.cancel();
  }, [controller]);

  // The shortcut machine: a tap toggles, a hold is push to talk, Escape cancels. Events come from the composer's form (the focus is in it).
  const shortcut = useRef(initialShortcut);
  useEffect(() => {
    const box = textareaRef.current;
    const host: HTMLElement | null = box === null ? null : (box.closest("form") ?? box);
    if (controller === null || host === null) return;
    const now = (): number => latest.current.options.deps?.now?.() ?? Date.now();
    const feed = (event: ShortcutEvent): void => {
      const result = reduceShortcut(shortcut.current, event, currentVoicePrefs().shortcutMode);
      shortcut.current = result.state;
      if (result.effect === ShortcutEffect.Start) {
        // A recording the button opened: the chord stops it instead.
        if (controller.getView().canStop) {
          shortcut.current = { mode: ShortcutMode.Releasing };
          void controller.stop();
        } else void begin().then((started) => { if (!started) shortcut.current = initialShortcut; });
      } else if (result.effect === ShortcutEffect.Stop) void controller.stop();
      else if (result.effect === ShortcutEffect.Cancel) void controller.cancel();
    };
    const down = (event: KeyboardEvent): void => {
      if (latest.current.options.readOnly === true) return;
      if (event.key === "Escape") {
        if (!controller.getView().canCancel) return;
        event.preventDefault();
        feed({ kind: ShortcutEventKind.Escape });
        if (controller.getView().canCancel) void controller.cancel();
        return;
      }
      if (chordOf(event) !== DICTATION_CHORD) return;
      event.preventDefault();
      feed({ kind: ShortcutEventKind.Down, at: now(), repeat: event.repeat });
    };
    const up = (event: KeyboardEvent): void => {
      // The modifiers may be released first, so only the letter is matched.
      if (event.key.toUpperCase() === "V" && shortcut.current.mode !== ShortcutMode.Idle) feed({ kind: ShortcutEventKind.Up, at: now() });
    };
    host.addEventListener("keydown", down);
    host.addEventListener("keyup", up);
    return () => {
      host.removeEventListener("keydown", down);
      host.removeEventListener("keyup", up);
    };
  }, [controller, begin, textareaRef]);
  // A recording that ended by itself (an error, a commit) leaves the machine idle.
  useEffect(() => {
    if (view.phase === DictationPhase.Idle || view.phase === DictationPhase.Error) shortcut.current = reduceShortcut(shortcut.current, { kind: ShortcutEventKind.SessionEnded }).state;
  }, [view.phase]);

  // Another pane took the session while recording: nothing is kept.
  useEffect(() => {
    if (readOnly) void controller?.cancel();
  }, [readOnly, controller]);

  return useMemo(
    () => ({ available: controller !== null && destinationUsable(raw), capability: resolved?.capability ?? null, view, disabled: readOnly, toggle, cancel }),
    [controller, resolved, raw, view, readOnly, toggle, cancel],
  );
}
