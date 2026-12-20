import { PluginCapability, type PluginCapabilityName } from "./Capabilities";

/** The trust tier of a plugin. The host derives it from the source; a plugin never sets it. */
export const PluginTrust = { Bundled: "bundled", User: "user", Marketplace: "marketplace", SelfEdited: "self_edited" } as const;
export type PluginTrust = (typeof PluginTrust)[keyof typeof PluginTrust];

/** The two sources a host may put on a plugins row (`source`); a file row cannot claim `bundled` or `path`. */
export const RowSource = { Marketplace: "marketplace", Agent: "agent" } as const;
export type RowSource = (typeof RowSource)[keyof typeof RowSource];

export type PluginSource = "bundled" | "path" | "marketplace" | "agent";

export function trustFromSource(source: PluginSource): PluginTrust {
  switch (source) {
    case "bundled":
      return PluginTrust.Bundled;
    case "path":
      return PluginTrust.User;
    case "marketplace":
      return PluginTrust.Marketplace;
    case "agent":
      return PluginTrust.SelfEdited;
  }
}

/** What a tier does with a capability. `WorkerOnly` waits for the worker isolation (w9) and is refused until then. */
export const TierRule = {
  Auto: "auto",
  AskOnce: "ask_once",
  AskEachVersion: "ask_each_version",
  Ask: "ask",
  AskHighRisk: "ask_high_risk",
  SecondConfirmation: "second_confirmation",
  WorkerOnly: "worker_only",
  OperatorAllow: "operator_allow",
  OperatorAllowSecond: "operator_allow_second",
  Refused: "refused",
} as const;
export type TierRule = (typeof TierRule)[keyof typeof TierRule];

type Row = Record<PluginTrust, TierRule>;
const row = (user: TierRule, marketplace: TierRule, selfEdited: TierRule): Row => ({
  bundled: TierRule.Auto,
  user,
  marketplace,
  self_edited: selfEdited,
});

const contribute = row(TierRule.AskOnce, TierRule.AskOnce, TierRule.AskEachVersion);
const intercept = row(TierRule.Ask, TierRule.Ask, TierRule.Ask);
const hostScoped = row(TierRule.Ask, TierRule.WorkerOnly, TierRule.Refused);
const hostRisk = row(TierRule.AskHighRisk, TierRule.WorkerOnly, TierRule.Refused);
const bundledOnly = row(TierRule.Refused, TierRule.Refused, TierRule.Refused);

/** The tier-by-capability table of docs/PLUGIN_CAPABILITIES.md, as data. */
export const CAPABILITY_POLICY: Record<PluginCapabilityName, Row> = {
  contribute_tools: contribute,
  contribute_skills: contribute,
  contribute_agents: contribute,
  contribute_commands: contribute,
  contribute_ui: contribute,
  contribute_prompts: contribute,
  hooks_observe: intercept,
  hooks_gate: intercept,
  turn_tools: intercept,
  delegate_options: intercept,
  data: intercept,
  files: intercept,
  vectors: intercept,
  events_publish: intercept,
  events_subscribe: intercept,
  network: hostScoped,
  fs: hostScoped,
  native: hostRisk,
  secrets: hostRisk,
  browser_automation: hostRisk,
  computer_automation: hostRisk,
  dictation: hostRisk,
  [PluginCapability.InvokeModels]: bundledOnly,
  [PluginCapability.SpawnDelegates]: bundledOnly,
  // marketplace: worker only (w9), plus an operator allow once w9 lands
  mcp_servers: hostRisk,
  replace_prompt: row(TierRule.Ask, TierRule.OperatorAllow, TierRule.Refused),
  replace_seam: row(TierRule.SecondConfirmation, TierRule.OperatorAllowSecond, TierRule.Refused),
};

export function tierRule(capability: PluginCapabilityName, trust: PluginTrust): TierRule {
  return CAPABILITY_POLICY[capability][trust];
}

/** Refused now: `WorkerOnly` stays refused until the worker isolation (w9) exists. */
export function isRefusedNow(rule: TierRule): boolean {
  return rule === TierRule.Refused || rule === TierRule.WorkerOnly;
}

export const GrantExpiry = { None: "none", Once: "once", Session: "session", Days30: "30_days" } as const;
export type GrantExpiry = (typeof GrantExpiry)[keyof typeof GrantExpiry];

const HIGH_RISK: ReadonlySet<PluginCapabilityName> = new Set([
  PluginCapability.Native,
  PluginCapability.Secrets,
  PluginCapability.McpServers,
  PluginCapability.Network,
  PluginCapability.Fs,
  PluginCapability.ReplacePrompt,
  PluginCapability.ReplaceSeam,
]);

/** Default expiry choices: a high-risk capability is `once` or `session` (the ask picks; `once` is the default), others 30 days, bundled none. */
export function defaultExpiry(capability: PluginCapabilityName, trust: PluginTrust): GrantExpiry {
  if (trust === PluginTrust.Bundled) {
    return GrantExpiry.None;
  }
  return HIGH_RISK.has(capability) ? GrantExpiry.Once : GrantExpiry.Days30;
}

/** Where a plugin comes from: `core` ships with the host, `community` does not. */
export const PluginKind = { Core: "core", Community: "community" } as const;
export type PluginKind = (typeof PluginKind)[keyof typeof PluginKind];

/** The one place that derives the kind. A plugin never sets its own kind. */
export function pluginKind(trust: PluginTrust): PluginKind {
  switch (trust) {
    case PluginTrust.Bundled:
      return PluginKind.Core;
    case PluginTrust.User:
    case PluginTrust.Marketplace:
    case PluginTrust.SelfEdited:
      return PluginKind.Community;
  }
}
