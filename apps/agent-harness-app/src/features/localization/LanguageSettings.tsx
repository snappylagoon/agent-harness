import { LocaleStatus } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { SettingsRow } from "../settings/Group";
import { useLanguagePreference } from "./AppLocalization";
import { LanguagePreference } from "./Preferences";

export function LanguageSettings() {
  const { engine, state } = useLocalization();
  const { preference, development, select } = useLanguagePreference();
  return <SettingsRow label={engine.t("app.settings.language")} htmlFor="app-language" description={engine.t("app.settings.languageHelp")}>
    <div className="flex min-w-0 flex-col gap-1">
      <select id="app-language" value={preference} onChange={(event) => select(event.target.value)} className="h-(--chrome-control-height) max-w-full rounded-md border bg-background px-2 text-sm">
        <option value={LanguagePreference.System}>{engine.t("app.settings.system")}</option>
        <option value={LanguagePreference.English}>{engine.t("app.settings.english")}</option>
        {development ? <option value={LanguagePreference.Pseudo}>{engine.t("app.settings.pseudo")}</option> : null}
      </select>
      {state.status === LocaleStatus.Loading ? <p role="status" className="text-xs text-muted-foreground">{engine.t("app.settings.languageLoading")}</p> : state.status === LocaleStatus.Failed ? <p role="alert" className="text-xs text-muted-foreground">{engine.t("app.settings.languageFailed")}</p> : null}
    </div>
  </SettingsRow>;
}
