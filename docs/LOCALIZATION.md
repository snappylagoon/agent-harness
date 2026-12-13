# Localization

`@agent-harness/i18n` provides a browser-safe Lingui 6.13 engine. English is bundled and immediately usable offline. The only other catalog is development pseudolanguage `en-XA`; there is no real non-English coverage yet. Each app or test creates its own instance. The separate `@agent-harness/i18n/react` entry provides React bindings; the core entry does not import React or Node tooling.

```ts
import { createLocalization, createFormatters } from "@agent-harness/i18n";

const engine = createLocalization({
  development: false,
  ports: {
    detect: () => ["en-GB"],
    readPreference: () => undefined,
    writePreference: (locale) => { /* platform-owned preference storage */ },
  },
});
await engine.initialize();
engine.t("common.items.count", { count: 2 });
const format = createFormatters({ regionLocale: "en-GB", timeZone: "UTC", currency: "EUR" });
format.currency(12);
```

## Runtime API

| Export | Contract |
|---|---|
| `createLocalization(options?)` | Owns one Lingui instance, bundled English, catalog loading and local transitions |
| `LocalizationOptions` | `development?`, `ports?`, `loadCatalog?: (locale, signal) => Promise<Messages>` |
| `LocalePorts` | Synchronous optional `detect(): readonly string[]`, `readPreference(): string \| undefined`, `writePreference(locale): void` |
| `engine.initialize(signal?)` | Read explicit preference, otherwise detect; returns `Promise<LocaleState>` |
| `engine.activate(preference?, signal?)` | Undefined means system; returns `Promise<LocaleState>`; latest request owns activation |
| `engine.cancel()` | Abort pending request, retain current catalog |
| `engine.getState()` | Snapshot for the owning provider; no second event bus |
| `engine.t(id, values?)` | Generated semantic `MessageId`; named values required when the message uses them |
| `engine.i18n` | Lingui instance for `Trans` and Lingui hooks; use `engine.activate` for language changes |
| `Locale` | `English: "en"`, `Pseudo: "en-XA"` |
| `LocaleStatus` | `Loading: "loading"`, `Ready: "ready"`, `Failed: "failed"` |
| `transitionLocale(state,event)` | Pure exhaustive reducer; events `requested`, `loaded`, `failed`, `cancelled` |
| `negotiateLocale(preferences, options?)` | Canonical BCP47 lookup with English fallback; malformed/unsupported tags ignored |
| `localeMetadata(locale)` | Canonical tag and script-aware `ltr`/`rtl` direction; no catalog support implied |
| `MessageId`, `MessageValues`, `Translate` | Generated ID/placeholder typing and typed translation function |
| `Messages` | Lingui compiled catalog type for custom loading adapters |

Detection never selects pseudo, even in development. Only an explicit preference with `development: true` enables it. Hosts must pass their build's development flag. Preference read/detection exceptions fall back to English; write failure leaves the already activated catalog usable. Storage and platform APIs are injected; the engine does not access browser globals, files or OS preferences. Ports are synchronous because browser/app preference stores supply already-read state; asynchronous storage should be resolved by its platform owner before constructing the engine.

| State/event | Result |
|---|---|
| Any / request | Loading with current usable locale, requested locale and increasing request ID |
| Current loading / loaded | Activate catalog, ready |
| Current loading / failure | Failed with error and previous usable locale |
| Current loading / abort or owner cleanup | Ready with previous locale |
| Stale completion/failure/abort | Ignore |
| Failed / retry | New loading request |

All states contain `locale` and `requestId`. Loading and failed contain `requestedLocale`; only failed contains `error`. English bypasses asynchronous loaders. Other catalogs merge over English so omitted translations remain usable. A custom loader receives `AbortSignal`; the engine also checks cancellation/request identity when adapters ignore abort. The host owns cancellation of network/filesystem work inside adapters.

## React

`LocalizationProvider({engine, children})` owns initialization and cancellation. `useLocalization()` returns `{engine, state, activate}`; call this `activate(preference?)` to update provider status. Initialization and activation publish the engine's current snapshot when React applies the update; a settled promise's captured result cannot overwrite a newer request. The provider guards old asynchronous callbacks across teardown and engine replacement. Create a stable engine outside rendering or with a stable initializer. One provider owns each engine; app identity changes should create a fresh instance. `I18nProvider`, `useLingui` and `Trans` are also reexported from the React entry. Lingui drives message rerenders; the provider owns loading/ready/failed status. Calling engine methods outside that owner does not provide a separate status subscription.

## Formatting and direction

`createFormatters({regionLocale, timeZone?, currency?})` returns `number(value, options?)`, `date(Date | number, options?)`, `relativeTime(value, unit, options?)` and `currency(value, code?)`, all returning strings via `Intl`. Currency requires an explicit default or argument and never converts values. The formatters do not infer region, timezone or currency from UI language. Keep the user's existing choices; UI translation is a separate preference.

Direction metadata supports future RTL catalogs and script overrides. It does not reverse the app layout or advertise Arabic/Hebrew support. Use logical CSS properties during future migrations; verify actual layout before shipping an RTL language.

## Catalog workflow

Author descriptor arrays `{id, message, comment}` in `packages/i18n/catalogs/source/*.messages.json` for common messages, or `apps/agent-harness-app/src/locales/*.messages.json` for app features. IDs use stable owner/feature/meaning namespaces, such as `app.composer.send`; never use English as an ID. Comments describe translator context. Complete ICU messages carry named values and plural/select `other` branches. Do not concatenate fragments or translate identifiers, provider/model IDs, enum values, protocol strings, prompts, tool descriptions or user content.

| Command | Result |
|---|---|
| `bun run i18n:extract` | Validate descriptors; deterministic extracted catalog plus standard Lingui custom-extractor JSON interoperability in ignored `.tmp` |
| `bun run i18n:compile` | Validate and generate compiled English/pseudo modules and TypeScript ID/value contracts |
| `bun run i18n:check` | Reject missing/stale generated artifacts; never write files |
| `bun run i18n:test` | Focused engine, catalog, bundle and React lifecycle tests |

Generated outputs under `packages/i18n/src/generated/` and `packages/i18n/catalogs/extracted.json` are build-owned, checked in for direct workspace consumers, and never edited manually. `preapp:build` regenerates them. Run compile/check after source changes and commit generated changes with their sources. App source discovery tolerates an absent source folder; future feature catalogs participate when present. Source arrays allow duplicate-ID detection before object merging. One descriptor produces its ID/value typing and all compiled catalogs; no per-message hand-maintained placeholder table exists.

Compilation uses Lingui's `compileMessageOrThrow`; pseudolocalization maps only literal text tokens, expanding accented vowels while preserving ICU choices, interpolation values, pound substitutions and markup. `en-XA` modules are loaded lazily when explicitly enabled. Production runtime builds remove Lingui's development compiler via the standard `process.env.NODE_ENV` production definition. No Babel macro pipeline or Vite plugin is required by these descriptors. Development Lingui itself includes its optional message compiler; Node/CLI never enter the core browser graph.

Catalog validation rejects malformed descriptors, duplicate IDs, unnamed or inconsistently typed placeholders, invalid ICU and absent `other` choices. The tooling's `completeness` helper reports translated vs missing IDs separately from usability through English fallback; placeholder mismatch and unknown translated IDs fail. There are no translator-edited real-language files until a language is explicitly added and reviewed. Future adapters must validate their translated source catalogs with these checks before compiling/loading them.

## Migration boundaries

Migrate a feature's visible messages and formatting together, preserving English defaults and value semantics. Keep feature catalog ownership with that feature. App pilot namespaces are `app.shell`, `app.sidebar`, `app.projects`, `app.notifications`, `app.composer`, `app.settings`, and `app.format`. Existing unported messages remain English. There is no automatic string replacement across the repository.

Web and desktop share this engine and these catalogs. React Native can reuse the React binding with injected platform preference ports; other runtimes need catalog adapters. Native Rust translations do not follow automatically. Plugin catalogs may use owner-prefixed IDs such as `plugin.owner.feature.message`; a future catalog adapter must reject collisions and supply compiled messages. This boundary adds no plugin manifest fields, SDK capabilities or cross-feature events.

Verified upstream guidance: [Lingui core](https://lingui.dev/ref/core), [React integration](https://lingui.dev/tutorials/react/), [CLI](https://lingui.dev/ref/cli), and [catalog formats](https://lingui.dev/ref/catalog-formats). The installed packages are pinned together at 6.13.0; this repository runs Bun 1.4.5, Vite 8 and React plugin 6. Compatibility is verified through actual extraction, package typechecking, production browser bundling and the app build, with no macro transform.
