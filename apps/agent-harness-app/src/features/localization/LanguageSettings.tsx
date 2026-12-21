import { LocaleStatus } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { SettingsRow } from "../settings/Group";
import { useLanguagePreference } from "./AppLocalization";
import { LanguagePreference } from "./Preferences";

export function LanguageSettings() {
  const { engine, state } = useLocalization();
  const { preference, development, select } = useLanguagePreference();
  return <SettingsRow label={engine.t("app.settings.language")} htmlFor="app-language" description={engine.t("app.settings.languageHelp")}>
    <div className="flex min-w-0 flex-col gap-1">
      <ChoiceSelect id="app-language" value={preference} onChange={select} options={[
        { value: LanguagePreference.System, label: engine.t("app.settings.system") },
        { value: LanguagePreference.English, label: engine.t("app.settings.english") },
        ...(development ? [{ value: LanguagePreference.Pseudo, label: engine.t("app.settings.pseudo") }] : []),
      ]} />
      {state.status === LocaleStatus.Loading ? <p role="status" className="text-xs text-muted-foreground">{engine.t("app.settings.languageLoading")}</p> : state.status === LocaleStatus.Failed ? <p role="alert" className="text-xs text-muted-foreground">{engine.t("app.settings.languageFailed")}</p> : null}
    </div>
  </SettingsRow>;
}
