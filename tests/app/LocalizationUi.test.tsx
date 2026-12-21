import { afterEach, expect, test } from "bun:test";
import { choosePopupOption, cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { act, useEffect } from "react";
import { createLocalization } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { AppLocalization } from "@agent-harness/app/features/localization/AppLocalization";
import { LanguageSettings } from "@agent-harness/app/features/localization/LanguageSettings";
import { explicitLanguage, languagePreference, readLanguagePreference, saveLanguagePreference } from "@agent-harness/app/features/localization/Preferences";
import { ComposerStop } from "@agent-harness/app/features/chat/StopButton";
import { formatBytes, formatRelative, formatShort, formatUsd, formatUsdShort } from "@agent-harness/app/lib/Format";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";

releaseDom();
afterEach(() => { cleanup(); resetPluginState(); });

test.each([
  ["en", false, "en"], ["en-XA", false, "system"], ["en-XA", true, "en-XA"],
  ["pt-PT", true, "system"], [null, false, "system"], [{ locale: "en" }, false, "system"],
] as const)("stored preference %p in development=%p resolves to %s", (stored, development, expected) => {
  expect(languagePreference(stored, development)).toBe(expected);
});

test("production language settings offer only System and English, preserving explicit versus detected preference", async () => {
  const view = render(<LanguageSettings />);
  const select = view.getByRole("combobox", { name: "Language" });
  fireEvent.click(select);
  const popup = await view.findByRole("listbox");
  expect(within(popup).getAllByRole("option").map((option) => option.textContent)).toEqual(["System", "English"]);
  await choosePopupOption(select, "English");
  expect(readLanguagePreference(false)).toBe("en");
  await choosePopupOption(select, "System");
  expect(explicitLanguage(readLanguagePreference(false))).toBeUndefined();
});

test("locale changes preserve mounted draft content, update action labels and document metadata, and keep named values intact", async () => {
  const engine = createLocalization({ development: true });
  let mounts = 0;
  function Draft() {
    const { engine } = useLocalization();
    useEffect(() => { mounts++; }, []);
    return <><textarea aria-label="fixture draft" defaultValue="User text {name} 그대로" /><span data-testid="filename">{engine.t("app.composer.removeFile", { name: "invoice-{name}-日本語.txt" })}</span><ComposerStop onStop={() => {}} /></>;
  }
  const view = render(<AppLocalization development engine={engine}><LanguageSettings /><Draft /></AppLocalization>);
  const draft = view.getByLabelText("fixture draft");
  const stop = view.getByRole("button", { name: "Stop" });
  await choosePopupOption(view.getByRole("combobox", { name: "Language" }), "Pseudo (development only)");
  await waitFor(() => expect(document.documentElement.lang).toBe("en-XA"));
  expect(document.documentElement.dir).toBe("ltr");
  expect(view.getByLabelText("fixture draft")).toBe(draft);
  expect((draft as HTMLTextAreaElement).value).toBe("User text {name} 그대로");
  expect(mounts).toBe(1);
  expect(stop.getAttribute("aria-label")).toBe(engine.t("app.composer.stop"));
  expect(stop.getAttribute("aria-label")).not.toBe("Stop");
  expect(view.getByTestId("filename").textContent).toContain("invoice-{name}-日本語.txt");
});

test("failed catalog selection keeps English actions usable and exposes the engine failure", async () => {
  const engine = createLocalization({ development: true, loadCatalog: async () => { throw Error("fixture missing catalog"); } });
  const view = render(<AppLocalization development engine={engine}><LanguageSettings /><ComposerStop onStop={() => {}} /></AppLocalization>);
  await choosePopupOption(view.getByRole("combobox", { name: "Language" }), "Pseudo (development only)");
  expect((await view.findByRole("alert")).textContent).toBe("The selected language could not be loaded. English is available.");
  expect(view.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(document.documentElement.lang).toBe("en");
});

test("saved unsupported production pseudo preference bootstraps safely in English", async () => {
  saveLanguagePreference("en-XA");
  const engine = createLocalization({ ports: { detect: () => ["pt-PT"], readPreference: () => explicitLanguage(readLanguagePreference(false)) } });
  render(<AppLocalization engine={engine}><LanguageSettings /></AppLocalization>);
  await waitFor(() => expect(engine.getState().status).toBe("ready"));
  expect(engine.getState().locale).toBe("en");
});

test("rapid selection keeps the latest preference and ignores a late pseudo catalog", async () => {
  let release: ((messages: {}) => void) | undefined;
  const engine = createLocalization({ development: true, loadCatalog: () => new Promise((resolve) => { release = resolve; }) });
  const view = render(<AppLocalization development engine={engine}><LanguageSettings /><ComposerStop onStop={() => {}} /></AppLocalization>);
  const select = view.getByRole("combobox", { name: "Language" });
  await choosePopupOption(select, "Pseudo (development only)");
  expect(view.getByRole("status").textContent).toBe("Loading language…");
  await choosePopupOption(select, "English");
  await act(async () => { release?.({}); });
  expect(engine.getState().locale).toBe("en");
  expect(readLanguagePreference(true)).toBe("en");
  expect(view.getByRole("button", { name: "Stop" })).toBeTruthy();
});

test("blocked browser storage retains the app preference in the existing memory seam", () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", { configurable: true, get: () => { throw Error("blocked fixture storage"); } });
  try {
    saveLanguagePreference("en");
    expect(readLanguagePreference(false)).toBe("en");
    saveLanguagePreference("system");
    expect(explicitLanguage(readLanguagePreference(false))).toBeUndefined();
  } finally {
    if (descriptor) Object.defineProperty(window, "localStorage", descriptor);
    else Reflect.deleteProperty(window, "localStorage");
  }
});

test("display helpers receive locale explicitly while money keeps its exact USD value", async () => {
  const engine = createLocalization({ development: true });
  await engine.activate("en-XA");
  const now = Date.parse("2026-12-13T12:00:00Z");
  const ago = new Date(now - 300_000).toISOString();
  expect(formatShort(ago, now, { translate: engine.t })).toBe(engine.t("app.format.minutes", { count: 5 }));
  expect(formatBytes(1024, { translate: engine.t })).toContain("1.0");
  expect(formatRelative(ago, now, { regionLocale: "fr-FR" })).toBe(new Intl.RelativeTimeFormat("fr-FR", { numeric: "auto" }).format(-5, "minute"));
  expect(formatUsd("0.000000000000000001")).toBe("$0.000000000000000001");
});

test.each([
  ["0.000639551", "$0.00064"],
  ["0.000052197955801976", "$0.000053"],
  ["0.0021", "$0.0021"],
  ["0.00201", "$0.0021"],
  ["1.234", "$1.3"],
  ["12", "$12"],
  ["0", "$0"],
])("formatUsdShort rounds %s up to %s", (input, expected) => {
  expect(formatUsdShort(input)).toBe(expected);
});
