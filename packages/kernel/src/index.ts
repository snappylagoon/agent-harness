export { Context, Service } from "@snappylagoon/core/cordis";
export { CAPABILITY_SCOPES, PluginCapability, canonicalCapability, legacyCapability, formatCapability, parseCapability } from "./Capabilities";
export type { CapabilityParse, ParsedCapability, PluginCapabilityName } from "./Capabilities";
export { CAPABILITY_POLICY, GrantExpiry, PluginKind, PluginTrust, RowSource, TierRule, defaultExpiry, isRefusedNow, pluginKind, tierRule, trustFromSource } from "./Trust";
export { DESCRIPTION_MAX, MANIFEST_FILE, EntrySelectionCode, ManifestErrorCode, ManifestMismatchCode, ManifestSource, PluginCategory, checkManifestAgainstCode, hostVersionSatisfies, idFromPackageName, loadPluginManifest, manifestFolderOf, parsePluginManifest, selectPluginEntry } from "./Manifest";
export type { EntrySelection, ManifestError, ManifestLoad, ManifestMismatch, ManifestParse, PluginEntry, PluginManifest } from "./Manifest";
export type { PluginSource } from "./Trust";
export { BUNDLED_GRANTOR, GrantEventKind, GrantStatus, effectiveCapabilities, grantStep, isGranted } from "./Grants";
export type { GrantEvent, GrantState } from "./Grants";
export { CapabilityDeniedError, ENFORCED_CAPABILITIES, LEGACY_CAPABILITIES, REGISTRY_CAPABILITY, capabilityDenied, declaredCapabilities, declaredWires, effectiveSetOf, guardCtx, legacyCapabilitiesWarning, requireCapability, requireHookCapability, trustOfModule } from "./CapabilityCtx";
export { pluginEventsView, topicCovers } from "./PluginEvents";
export type { IPluginEventsFacade, IPluginEventsOptions } from "./PluginEvents";
export type { IDeclaring, IEffectiveInput, IGrantSource, IGuardOptions } from "./CapabilityCtx";
export { KILL_ORDER, KILLED_CAPABILITY, KillStage, SAFE_MODE_ENV, SAFE_MODE_REASON, killPlan, safeModeFromEnv } from "./Kill";
export type { IKillHandler, IKillReport } from "./Kill";
export { definePlugin } from "./Plugin";
export type { IPlugin, IPluginDefinition, ServiceKey } from "./Plugin";
export { detectProjectType } from "./Detect";
export type { IProjectTypeDetection } from "./Detect";
export { DuplicateEntryError, Registry } from "./Registry";
export type { IRegistryChange, IRegistryRow } from "./Registry";
export {
  AgentsRegistry,
  CommandsRegistry,
  HarnessesRegistry,
  HooksRegistry,
  TurnToolsRegistry,
  AssignableAgentsRegistry,
  DelegatesRegistry,
  ModelsRegistry,
  ProjectTypesRegistry,
  PromptsRegistry,
  UserPromptsRegistry,
  ProvidersRegistry,
  REGISTRY_KEYS,
  REGISTRY_SERVICES,
  SEAM_KEYS,
  ComputerUnavailableReason,
  SkillsRegistry,
  ToolsRegistry,
  InvalidUiEntryError,
  UiRegistry,
  uiOwnerOf,
} from "./Services";
export type { ComputerUnavailableReasonName, IAgentExtension, IAgentExtensionsService, IBrowserActionView, IBrowserAutomationPort, IBrowserCall, IBrowserCaptureView, IBrowserGeneration, IBrowserReceipt, IComputerActionView, IComputerAutomationPort, IComputerCall, IComputerCaptureView, IComputerGeneration, IComputerReceipt, IComputerUseService, IDictationPort, IDictationService, IDictationUtterance, IHookEntry, IPluginLifecycleService, ITaskBoardService, ITurnToolRuntime, ITurnToolsEntry, RegistryKey, SeamKey, TurnServices, TurnToolRow, TurnToolsQuery, TurnToolsResult } from "./Services";
export { pickAssignmentOptions, registerAssignmentOptions, pickDelegateOptions, registerDelegateOptions } from "./AssignableAgents";
export type { IAssignmentOfferScope, IAssignmentOptions, IAssignableAgentsEntry, IPluginAssignableAgentsSpec, IDelegateOfferScope, IDelegateOptions, IDelegatesEntry, IPluginDelegatesSpec } from "./AssignableAgents";
export { registerTurnTools } from "./TurnTools";
export type { IPluginTurnToolsSpec } from "./TurnTools";
export { HostLookup, requireLookupAccess, scopeLookups } from "./HookLookups";
export type { IHookIssueFilter, IHookIssueView, IHookLookupScope, IHookLookupSource, IHookLookups, IHookProjectView, IHookSessionView } from "./HookLookups";
export { HOOK_TIMEOUT_MS, registerHook } from "./Hooks";
export type { IPluginHookSpec } from "./Hooks";
export { UI_CONTRACT, UI_SLOT_SINCE } from "@agent-harness/protocol/wire";
export { CommandAccess, CommandArgumentType, CommandKind, CommandOrigin, CommandRequires, UserPromptOrigin } from "./Entries";
export type {
  CommandValues,
  IAccessService,
  IAgentEntry,
  IAgentRequires,
  IClockService,
  IDataService,
  IEventsService,
  IPluginEventView,
  ICommandArgument,
  ICommandContext,
  ICommandEntry,
  ICommandOutcome,
  IUserPromptEntry,
  IUserPromptsWorkspaceService,
  IWorkspaceUserPrompt,
  IVersionApplier,
  IVersionApplyContext,
  IVersionKind,
  IVersionRecordOptions,
  IVersionRecordResult,
  IVersionRegistration,
  IVersionsService,
  IEmbeddingService,
  IEntry,
  IHarnessEntry,
  IProjectTypeEntry,
  IProjectTypeMatch,
  IModelEntry,
  IPromptEntry,
  IPromptParameter,
  IProviderEntry,
  IScreenService,
  ISecretsService,
  ISkillEntry,
  IStorageService,
  ITenantService,
  IExtractorsService,
  IAuthService,
  IFilesService,
  IToolCall,
  IToolEntry,
  IUiEntry,
  ITraceStoreService,
} from "./Entries";
export { MissingExportError, bootHarness, modulesOf } from "./Boot";
export { legacyPluginSource } from "./LegacySource";
export type {
  IBootConfig,
  IKernel,
  IKernelSnapshot,
  IPluginSnapshot,
  IReloadConfig,
  IReloadSnapshot,
  IWatchOptions,
} from "./Boot";
export { liveClock, liveService, onRegistryChange } from "./Live";
export { isWatching, watchFiles } from "./Watch";
export { Reloader, configureSharedModules } from "./reload";
export type { PluginHandle, PluginInfo, PluginSpec, ReloadResult, ReloadStatus, SweepReport } from "./reload";
export { PluginIsolation, PluginRowSchema, PluginsConfigSchema, loadPluginsConfig, parsePluginsConfig, parsePluginsYaml } from "./Config";
export type { IPluginRow, IPluginRowInput, IPluginsConfig } from "./Config";
export { ProvenanceService } from "./Provenance";
export type { IProvenance, IProvenanceRecord, IProvenanceSubject } from "./Provenance";
export {
  CordisFiberState,
  IllegalPluginTransition,
  KernelDisposedError,
  KernelEventKind,
  KernelPhase,
  KeyedQueue,
  PluginEventKind,
  PluginPhase,
  PluginStatus,
  PluginVia,
  WatchEventKind,
  WatchPhase,
  fiberStatus,
  kernelStep,
  pluginStart,
  pluginStatus,
  pluginStep,
  watchStep,
} from "./Phases";
export type { PluginEvent, PluginRecord } from "./Phases";
export { LastGoodPhase, LastGoodSet, lastGoodStep } from "./LastGood";
export type { ILastGoodOptions, LastGoodRead, LastGoodState } from "./LastGood";
