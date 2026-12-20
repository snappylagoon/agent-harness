import type { Context } from "@deepseek-ai/cordis";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { PluginCapability, parseCapability } from "./Capabilities";
import type { PluginCapabilityName } from "./Capabilities";
import { effectiveCapabilities, isGranted } from "./Grants";
import type { GrantState } from "./Grants";
import type { IEventsService } from "./Entries";
import { pluginEventsView } from "./PluginEvents";
import type { IPluginDataDeclaration } from "./Plugin";
import type { IBrowserAutomationPort, IBrowserGeneration, IComputerAutomationPort, IComputerGeneration, IDictationPort, RegistryKey } from "./Services";
import { PluginTrust, trustFromSource } from "./Trust";

/**
 * Where the kernel reads grants. The kernel does not import storage: the host gives an implementation backed by `plugin_grants`.
 * With none, only bundled plugins keep their power (default closed).
 */
export interface IGrantSource {
  /** The grant of one declared capability (a wire string such as `data:notes`) for the bundle the plugin runs now; null when none. */
  get(pluginId: string, bundleHash: string, capability: string): GrantState | null;
  /** The trust tier of a plugin, when the host knows better than the row (its `source`, then its module specifier). Optional: the host normally sets `source` on the row instead. */
  trust?(pluginId: string): PluginTrust | undefined;
  /** The plugin's code changed (a new bundle hash): the host moves its non-bundled grants back to requested (event `code_changed`). Called once per new hash. */
  codeChanged?(pluginId: string, newHash: string): void;
}

/**
 * The capabilities the kernel enforces itself (the registry gates, and the seams the host enforces with the same set) against
 * the ones that are declared only for now (`network`, `fs`, `native`, `mcp_servers`: no code path checks them yet, so a grant of
 * them changes nothing). The host shows the difference as enforced / not enforced.
 */
export const ENFORCED_CAPABILITIES: ReadonlySet<PluginCapabilityName> = new Set([
  PluginCapability.ContributeTools,
  PluginCapability.ContributeSkills,
  PluginCapability.ContributeAgents,
  PluginCapability.ContributeCommands,
  PluginCapability.ContributeUi,
  PluginCapability.ContributePrompts,
  PluginCapability.HooksObserve,
  PluginCapability.HooksGate,
  PluginCapability.TurnTools,
  PluginCapability.DelegateOptions,
  PluginCapability.Data,
  PluginCapability.Files,
  PluginCapability.Vectors,
  PluginCapability.EventsPublish,
  PluginCapability.EventsSubscribe,
  PluginCapability.Secrets,
  PluginCapability.BrowserAutomation,
  PluginCapability.ComputerAutomation,
  PluginCapability.Dictation,
  PluginCapability.InvokeModels,
  PluginCapability.SpawnDelegates,
  PluginCapability.ReplacePrompt,
  PluginCapability.ReplaceSeam,
]);

/** The capability a registry's `register` needs. A registry not listed (models, providers, harnesses, projectTypes) is not gated; `hooks` is gated by `requireHookCapability`, which needs the hook kind. `turnTools` needs `turn_tools`; `delegates` needs `delegate_options`. */
export const REGISTRY_CAPABILITY: Partial<Record<RegistryKey, PluginCapabilityName>> = {
  tools: PluginCapability.ContributeTools,
  turnTools: PluginCapability.TurnTools,
  delegates: PluginCapability.DelegateOptions,
  skills: PluginCapability.ContributeSkills,
  agents: PluginCapability.ContributeAgents,
  commands: PluginCapability.ContributeCommands,
  ui: PluginCapability.ContributeUi,
  prompts: PluginCapability.ContributePrompts,
};

/**
 * The legacy set: what a bundled plugin with no `capabilities` field gets. The six `contribute_*` names only; never `turn_tools`
 * or a `hooks_*` name. A plugin that has the field gets exactly what it lists (plus its `data` folding), nothing implicit.
 */
export const LEGACY_CAPABILITIES: readonly PluginCapabilityName[] = [
  PluginCapability.ContributeTools,
  PluginCapability.ContributeSkills,
  PluginCapability.ContributeAgents,
  PluginCapability.ContributeCommands,
  PluginCapability.ContributeUi,
  PluginCapability.ContributePrompts,
];

/** The one warning for a bundled plugin that declares no `capabilities`. */
export function legacyCapabilitiesWarning(pluginId: string): string {
  return `bundled plugin "${pluginId}" declares no capabilities: it gets the legacy set (contribute_* only); list its capabilities explicitly`;
}

/** What a plugin declares: the `capabilities` field and the `data` declaration. */
export interface IDeclaring {
  readonly capabilities?: readonly string[];
  readonly data?: IPluginDataDeclaration;
}

/** The declared wire strings, with `data` folded in as `data:<collection>`, `files` and `vectors`. */
export function declaredWires(plugin: IDeclaring): string[] {
  const wires = [...(plugin.capabilities ?? [])];
  for (const collection of plugin.data?.collections ?? []) {
    wires.push(`${PluginCapability.Data}:${collection}`);
  }
  if (plugin.data?.files !== undefined && plugin.data.files !== false) {
    wires.push(PluginCapability.Files);
  }
  if (plugin.data?.vectors === true) {
    wires.push(PluginCapability.Vectors);
  }
  return [...new Set(wires)];
}

/** The declared capability names (without arguments), once each. A wire string that does not parse is left out (`definePlugin` refuses it). */
export function declaredCapabilities(plugin: IDeclaring): PluginCapabilityName[] {
  const names = new Set<PluginCapabilityName>();
  for (const wire of declaredWires(plugin)) {
    const parsed = parseCapability(wire);
    if (parsed.ok) {
      names.add(parsed.name);
    }
  }
  return [...names];
}

/** The trust tier of a row from its module specifier: a path is `user`; `cordis:` and package specifiers are `bundled`. A plugin never sets it. */
export function trustOfModule(module: string): PluginTrust {
  const isPath = module.startsWith(".") || module.startsWith("/") || module.startsWith("file:") || /^[A-Za-z]:[\\/]/.test(module) || module.includes("\\");
  return trustFromSource(isPath ? "path" : "bundled");
}

export interface IEffectiveInput {
  readonly pluginId: string;
  readonly plugin: IDeclaring;
  readonly trust: PluginTrust;
  readonly bundleHash?: string;
  readonly grants?: IGrantSource;
  /** The operator allow list of this plugin (wire strings), when the plugins file has an entry for it. Absent: no ceiling, no pre-approval. */
  readonly operatorAllow?: readonly string[];
}

/**
 * The effective set of a plugin: declared, allowed for the tier, and granted or pre-approved by the operator. Default closed: no
 * grant source and no allow entry leaves a non-bundled plugin with nothing.
 *
 * Choice for bundled plugins: a bundled plugin with no `capabilities` field is treated as declaring the legacy set (`LEGACY_CAPABILITIES`: every `contribute_*`, no
 * `turn_tools`, no `hooks_*`; the kernel warns once per plugin). Bundled is auto-granted, so it keeps working; a bundled plugin that does declare `capabilities` gets exactly those.
 * A name with an argument (`data:a`, `data:b`) is granted only when every declared wire of that name is granted.
 * An operator entry is also a ceiling: a capability outside it is not in the set.
 */
export function effectiveSetOf(input: IEffectiveInput): PluginCapabilityName[] {
  const { plugin, trust, pluginId, grants } = input;
  const bundleHash = input.bundleHash ?? "";
  const declared = declaredCapabilities(plugin);
  if (trust === PluginTrust.Bundled && plugin.capabilities === undefined) {
    for (const name of LEGACY_CAPABILITIES) {
      if (!declared.includes(name)) {
        declared.push(name);
      }
    }
  }
  const states: Partial<Record<PluginCapabilityName, GrantState | null>> = {};
  for (const wire of declaredWires(plugin)) {
    const parsed = parseCapability(wire);
    if (!parsed.ok) {
      continue;
    }
    const state = grants?.get(pluginId, bundleHash, wire) ?? null;
    const before = states[parsed.name];
    // one ungranted wire of a name keeps the whole name closed
    if (before === undefined || (isGranted(before) && !isGranted(state))) {
      states[parsed.name] = state;
    }
  }
  const allowed: PluginCapabilityName[] = [];
  for (const wire of input.operatorAllow ?? []) {
    const parsed = parseCapability(wire);
    if (parsed.ok) {
      allowed.push(parsed.name);
    }
  }
  const effective = effectiveCapabilities(declared, trust, states, allowed);
  return input.operatorAllow === undefined ? effective : effective.filter((name) => allowed.includes(name));
}

/** What a refused use throws: the error carries the `capability_denied` code and names the plugin and the capability. */
export class CapabilityDeniedError extends Error {
  readonly code = AiErrorCode.CapabilityDenied;

  constructor(
    readonly plugin: string,
    readonly capability: PluginCapabilityName,
  ) {
    super(`plugin "${plugin}" has no grant for capability "${capability}"`);
    this.name = "CapabilityDeniedError";
  }
}

export function capabilityDenied(plugin: string, capability: PluginCapabilityName): CapabilityDeniedError {
  return new CapabilityDeniedError(plugin, capability);
}

export interface IGuardOptions {
  readonly pluginId: string;
  /** The effective set; a function reads it at each use, so a grant or a revoke takes effect without a new proxy. */
  readonly effective: readonly PluginCapabilityName[] | (() => readonly PluginCapabilityName[]);
  /** Told of each refused use before it throws (the host turns it into an audit event). */
  readonly onDenied?: (plugin: string, capability: PluginCapabilityName) => void;
  /** The `events_subscribe:<topic>` arguments granted to the plugin, read at each use. Absent: none (default closed). */
  readonly grantedTopics?: () => readonly string[];
}

/** Throw `capability_denied` (after calling `onDenied`) when `capability` is not in the set. The one check every gate uses. */
export function requireCapability(options: IGuardOptions, capability: PluginCapabilityName): void {
  const set = typeof options.effective === "function" ? options.effective() : options.effective;
  if (!set.includes(capability)) {
    options.onDenied?.(options.pluginId, capability);
    throw capabilityDenied(options.pluginId, capability);
  }
}

/** What registering a hook needs: `hooks_gate` for a gate, `hooks_observe` or `hooks_gate` for an observer. */
export function requireHookCapability(options: IGuardOptions, kind: "observe" | "gate"): void {
  const set = typeof options.effective === "function" ? options.effective() : options.effective;
  if (kind === "gate" || !set.includes(PluginCapability.HooksObserve)) {
    requireCapability(options, PluginCapability.HooksGate);
  }
}

/** The browser port behind its capability: every verb, and every verb of a generation it hands out, checks the grant at its own call (a revoke acts at the next verb). */
function browserPortView(port: IBrowserAutomationPort, options: IGuardOptions): IBrowserAutomationPort {
  const need = () => requireCapability(options, PluginCapability.BrowserAutomation);
  const generation = (inner: IBrowserGeneration): IBrowserGeneration => ({
    check: () => { need(); inner.check(); },
    restriction: () => { need(); return inner.restriction(); },
    prepare: (call) => { need(); return inner.prepare(call); },
    await: (actionId, signal) => { need(); return inner.await(actionId, signal); },
    capture: (captureId, caller) => { need(); return inner.capture(captureId, caller); },
    cancelAll: () => { need(); return inner.cancelAll(); },
  });
  return {
    begin: (sessionId, turnId) => {
      need();
      const started = port.begin(sessionId, turnId);
      return "unavailable" in started ? started : generation(started);
    },
    checkSecrets: (text) => { need(); port.checkSecrets(text); },
    redact: (text) => { need(); return port.redact(text); },
  };
}

/** The computer port behind its capability: same rule as the browser port, every verb checks the grant at its own call. */
function computerPortView(port: IComputerAutomationPort, options: IGuardOptions): IComputerAutomationPort {
  const need = () => requireCapability(options, PluginCapability.ComputerAutomation);
  const generation = (inner: IComputerGeneration): IComputerGeneration => ({
    check: () => { need(); inner.check(); },
    restriction: () => { need(); return inner.restriction(); },
    prepare: (call) => { need(); return inner.prepare(call); },
    await: (actionId, signal) => { need(); return inner.await(actionId, signal); },
    capture: (captureId, caller) => { need(); return inner.capture(captureId, caller); },
    pixels: (captureId, caller) => { need(); return inner.pixels(captureId, caller); },
    cancelAll: () => { need(); return inner.cancelAll(); },
  });
  return {
    begin: (sessionId, turnId) => {
      need();
      const started = port.begin(sessionId, turnId);
      return "unavailable" in started ? started : generation(started);
    },
    ...(port.beginWhenBound === undefined ? {} : {
      beginWhenBound: async (sessionId: string, turnId: string | undefined, signal: AbortSignal) => {
        need();
        const started = await port.beginWhenBound!(sessionId, turnId, signal);
        return "unavailable" in started ? started : generation(started);
      },
    }),
    checkSecrets: (text) => { need(); port.checkSecrets(text); },
    redact: (text) => { need(); return port.redact(text); },
  };
}

/** The dictation port behind its capability: every verb checks the grant at its own call. */
function dictationPortView(port: IDictationPort, options: IGuardOptions): IDictationPort {
  const need = () => requireCapability(options, PluginCapability.Dictation);
  return {
    subscribe: (listener) => { need(); return port.subscribe(listener); },
    isListening: () => { need(); return port.isListening(); },
    stop: () => { need(); return port.stop(); },
  };
}

/**
 * The capability-checked view of a plugin's context: `ctx.<registry>.register(...)` of a gated registry needs its `contribute_*`.
 * Everything else passes through to the real context. The kernel enforces the same check at `Registry.register` for every row
 * (a loader row has no place to hand a proxy), so a plugin cannot skip it by not using this view.
 */
export function guardCtx(ctx: Context, options: IGuardOptions): Context {
  const registries = new Map<string, unknown>();
  let events: { service: unknown; view: unknown } | undefined;
  let browser: { service: unknown; view: unknown } | undefined;
  let computer: { service: unknown; view: unknown } | undefined;
  let dictation: { service: unknown; view: unknown } | undefined;
  return new Proxy(ctx, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop === "pluginEvents" && typeof value === "object" && value !== null) {
        if (events === undefined || events.service !== value) {
          events = { service: value, view: pluginEventsView(value as IEventsService, { ...options, grantedTopics: options.grantedTopics ?? (() => []) }) };
        }
        return events.view;
      }
      if (prop === "browserAutomation" && typeof value === "object" && value !== null) {
        if (browser === undefined || browser.service !== value) {
          browser = { service: value, view: browserPortView(value as IBrowserAutomationPort, options) };
        }
        return browser.view;
      }
      if (prop === "computerAutomation" && typeof value === "object" && value !== null) {
        if (computer === undefined || computer.service !== value) {
          computer = { service: value, view: computerPortView(value as IComputerAutomationPort, options) };
        }
        return computer.view;
      }
      if (prop === "dictationPort" && typeof value === "object" && value !== null) {
        if (dictation === undefined || dictation.service !== value) {
          dictation = { service: value, view: dictationPortView(value as IDictationPort, options) };
        }
        return dictation.view;
      }
      const capability = typeof prop === "string" ? REGISTRY_CAPABILITY[prop as RegistryKey] : undefined;
      if (capability === undefined || typeof value !== "object" || value === null) {
        return typeof value === "function" ? value.bind(target) : value;
      }
      let view = registries.get(prop as string);
      if (view === undefined || (view as { target: unknown }).target !== value) {
        view = {
          target: value,
          proxy: new Proxy(value, {
            get(registry, name) {
              if (name === "register") {
                return (...args: unknown[]) => {
                  requireCapability(options, capability);
                  return (registry as unknown as { register: (...rest: unknown[]) => unknown }).register(...args);
                };
              }
              const member = Reflect.get(registry, name, registry) as unknown;
              return typeof member === "function" ? member.bind(registry) : member;
            },
          }),
        };
        registries.set(prop as string, view);
      }
      return (view as { proxy: unknown }).proxy;
    },
  });
}
