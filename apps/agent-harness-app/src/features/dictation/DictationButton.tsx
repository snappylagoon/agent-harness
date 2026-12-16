import { useLocalization } from "@agent-harness/i18n/react";
import { LoaderCircleIcon, MicIcon, MicOffIcon, XIcon } from "lucide-react";

import { InputGroupButton } from "@/components/ui/input-group";
import { navigate } from "../../router/Router";
import { settingsAddress } from "../settings/SettingsNav";
import { DICTATION_CHORD } from "../layout/Keymap";
import { Tip } from "../sidebar/Tip";
import { DictationButtonKind, type DictationButtonState } from "./ButtonState";
import { DictationPhase } from "./DictationState";
import { dictationLabel, type Translate } from "./Messages";
import type { DictationApi } from "./useDictation";

// The microphone button of the composer's footer, with its cancel. Its look follows the ButtonState: hidden, a quiet setup button (a click opens Settings > Voice and records nothing) or ready. The phase comes from the session machine: the label,
// the meter (only while listening) and the busy spinner (preparing and stopping) are all derived from it. Sizes come from the chrome tokens.

const BARS = [0.55, 1, 0.7] as const;
const CHROME = "size-[var(--chrome-control-height)] rounded-full";

/** Three bars whose height follows the microphone level; the height does not animate under prefers-reduced-motion. */
function LevelMeter({ level }: { level: number }) {
  return (
    <span aria-hidden="true" data-slot="dictation-level" data-level={level.toFixed(2)} className="flex h-4 items-center gap-0.5">
      {BARS.map((weight, index) => (
        <span key={index} className="w-0.5 rounded-full bg-current transition-[height] duration-100 motion-reduce:transition-none" style={{ height: `${Math.round(20 + 80 * Math.min(1, level * weight))}%` }} />
      ))}
    </span>
  );
}

/** The name and tip of a setup button: what is missing, and that the click opens Settings > Voice. */
function setupText(t: Translate, state: DictationButtonState): string {
  switch (state.kind) {
    case DictationButtonKind.SetupEngine: return t("app.composer.dictationSetupEngine");
    case DictationButtonKind.SetupDownloading: return state.percent === null ? t("app.composer.dictationSetupDownloadingUnknown") : t("app.composer.dictationSetupDownloading", { percent: Math.round(state.percent) });
    case DictationButtonKind.SetupFailed: return t("app.composer.dictationSetupFailed");
    case DictationButtonKind.SetupConsent: return t("app.composer.dictationSetupConsent");
    default: return t("app.composer.dictationSetupModel");
  }
}

export function DictationButton({ dictation }: { dictation: DictationApi }) {
  const { engine } = useLocalization();
  const { view, button } = dictation;
  if (button.kind === DictationButtonKind.Hidden) return null;
  if (button.kind !== DictationButtonKind.Ready) {
    const text = setupText(engine.t, button);
    return (
      <Tip label={text}>
        <InputGroupButton type="button" variant="ghost" size="icon-sm" aria-label={text} data-setup={button.kind} className={`${CHROME} text-muted-foreground opacity-60`} onClick={() => navigate(settingsAddress("voice"))}>
          <MicOffIcon />
        </InputGroupButton>
      </Tip>
    );
  }
  const busy = view.phase === DictationPhase.Preparing || view.phase === DictationPhase.Stopping;
  const label = dictationLabel(engine.t, view.phase);
  const tip = view.phase === DictationPhase.Listening || view.phase === DictationPhase.Preparing
    ? engine.t("app.composer.dictationStopTip", { chord: DICTATION_CHORD })
    : view.phase === DictationPhase.Stopping ? label : engine.t("app.composer.dictationStartTip", { chord: DICTATION_CHORD });
  return (
    <>
      {view.canCancel ? (
        <Tip label={engine.t("app.composer.dictationCancel")}>
          <InputGroupButton type="button" variant="ghost" size="icon-sm" aria-label={engine.t("app.composer.dictationCancel")} className={CHROME} onClick={() => void dictation.cancel()}>
            <XIcon />
          </InputGroupButton>
        </Tip>
      ) : null}
      <Tip label={tip}>
        <InputGroupButton
          type="button"
          variant={view.phase === DictationPhase.Listening ? "default" : "ghost"}
          size="icon-sm"
          aria-label={label}
          aria-pressed={view.phase === DictationPhase.Listening}
          aria-disabled={dictation.disabled || view.phase === DictationPhase.Stopping}
          data-phase={view.phase}
          disabled={dictation.disabled}
          className={CHROME}
          onClick={() => void dictation.toggle()}
        >
          {view.phase === DictationPhase.Listening ? <LevelMeter level={view.level} /> : busy ? <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" /> : <MicIcon />}
        </InputGroupButton>
      </Tip>
    </>
  );
}
