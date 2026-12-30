import type { Context } from "@deepseek-ai/cordis";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { PluginCapability, canonicalCapability, legacyCapability, formatCapability, parseCapability } from "./Capabilities";
import type { PluginCapabilityName } from "./Capabilities";
import { effectiveCapabilities, isGranted } from "./Grants";
import type { GrantState } from "./Grants";
import type { IEventsService } from "./Entries";
import { pluginEventsView } from "./PluginEvents";
import type { IPluginDataDeclaration } from "./Plugin";
import type { IBrowserAutomationPort, IBrowserGeneration, IComputerAutomationPort, IComputerGeneration, IDictationPort, RegistryKey } from "./Services";
import { PluginTrust, trustFromSource } from "./Trust";

export interface IGrantSource {
  get(pluginId: string, bundleHash: string, capability: string): GrantState | null;
  trust?(pluginId: string): PluginTrust | undefined;
  codeChanged?(pluginId: string, newHash: string): void;
}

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
  PluginCapability.AssignmentOptions,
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
  PluginCapability.SpawnSubagents,
  PluginCapability.SpawnDelegates,
  PluginCapability.ReplacePrompt,
  PluginCapability.ReplaceSeam,
]);

export const REGISTRY_CAPABILITY: Partial<Record<RegistryKey, PluginCapabilityName>> = {
  tools: PluginCapability.ContributeTools,
  turnTools: PluginCapability.TurnTools,
  assignableAgents: PluginCapability.AssignmentOptions,
  delegates: PluginCapability.AssignmentOptions,
  skills: PluginCapability.ContributeSkills,
  agents: PluginCapability.ContributeAgents,
  commands: PluginCapability.ContributeCommands,
  ui: PluginCapability.ContributeUi,
  prompts: PluginCapability.ContributePrompts,
  userPrompts: PluginCapability.ContributePrompts,
};

export const LEGACY_CAPABILITIES: readonly PluginCapabilityName[] = [
  PluginCapability.ContributeTools,
  PluginCapability.ContributeSkills,
  PluginCapability.ContributeAgents,
  PluginCapability.ContributeCommands,
  PluginCapability.ContributeUi,
  PluginCapability.ContributePrompts,
];

export function legacyCapabilitiesWarning(pluginId: string): string {
  return `bundled plugin "${pluginId}" declares no capabilities: it gets the legacy set (contribute_* only); list its capabilities explicitly`;
}

export interface IDeclaring {
  readonly capabilities?: readonly string[];
  readonly data?: IPluginDataDeclaration;
}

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

export function declaredCapabilities(plugin: IDeclaring): PluginCapabilityName[] {
  const names = new Set<PluginCapabilityName>();
  for (const wire of declaredWires(plugin)) {
    const parsed = parseCapability(wire);
    if (parsed.ok) {
      names.add(canonicalCapability(parsed.name));
    }
  }
  return [...names];
}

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
  readonly operatorAllow?: readonly string[];
}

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
    const name = canonicalCapability(parsed.name);
    const currentWire = formatCapability({ ...parsed, name });
    const oldWire = formatCapability({ ...parsed, name: legacyCapability(parsed.name) });
    const state = grants?.get(pluginId, bundleHash, currentWire) ?? grants?.get(pluginId, bundleHash, oldWire) ?? null;
    const before = states[name];
    if (before === undefined || (isGranted(before) && !isGranted(state))) {
      states[name] = state;
    }
  }
  const allowed: PluginCapabilityName[] = [];
  for (const wire of input.operatorAllow ?? []) {
    const parsed = parseCapability(wire);
    if (parsed.ok) {
      allowed.push(canonicalCapability(parsed.name));
    }
  }
  const effective = effectiveCapabilities(declared, trust, states, allowed);
  return input.operatorAllow === undefined ? effective : effective.filter((name) => allowed.includes(name));
}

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
  readonly effective: readonly PluginCapabilityName[] | (() => readonly PluginCapabilityName[]);
  readonly onDenied?: (plugin: string, capability: PluginCapabilityName) => void;
  readonly grantedTopics?: () => readonly string[];
}

export function requireCapability(options: IGuardOptions, capability: PluginCapabilityName): void {
  const set = typeof options.effective === "function" ? options.effective() : options.effective;
  if (!set.some((name) => canonicalCapability(name) === canonicalCapability(capability))) {
    options.onDenied?.(options.pluginId, capability);
    throw capabilityDenied(options.pluginId, capability);
  }
}

export function requireHookCapability(options: IGuardOptions, kind: "observe" | "gate"): void {
  const set = typeof options.effective === "function" ? options.effective() : options.effective;
  if (kind === "gate" || !set.includes(PluginCapability.HooksObserve)) {
    requireCapability(options, PluginCapability.HooksGate);
  }
}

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

function dictationPortView(port: IDictationPort, options: IGuardOptions): IDictationPort {
  const need = () => requireCapability(options, PluginCapability.Dictation);
  return {
    subscribe: (listener) => { need(); return port.subscribe(listener); },
    isListening: () => { need(); return port.isListening(); },
    stop: () => { need(); return port.stop(); },
  };
}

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
