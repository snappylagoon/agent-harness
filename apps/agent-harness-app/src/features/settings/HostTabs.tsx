import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { LanguageSettings } from "../localization/LanguageSettings";

import type { MethodResult } from "@agent-harness/client-sdk";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { ProblemAlert } from "@/components/ProblemAlert";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

import { useClient, useConnection } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { entryOf, isNonChatOffering, resolvedModel } from "../chat/Models";
import { setNewSessionModelPrefs, useNewSessionModelPrefs } from "../chat/NewSessionModelPrefs";
import { ModelPicker } from "../models/ModelPicker";
import { useOfferings } from "../models/Offerings";
import { useSessionTypeList } from "../pickers/Hooks";
import { CodeText } from "../code/CodeText";
import { FLAGS, setFlag, useFlag } from "./Flags";
import { KeyboardShortcuts } from "./KeyBindings";
import type { FlagName } from "./Flags";
import { HostLink, hostLinkOf } from "./HostLink";
import { SettingsCategory, SettingsFact, SettingsGroup, SettingsRow, SettingsSearchContext } from "./Group";
import { LAYER_LABEL, showSetting, splitWarnings } from "./Settings";
import type { QueryFacts } from "../../client/LoadState";
import { SessionsHeader, searchable } from "./SessionsHeader";
import { TypeHistory, TypeSettingsEditor } from "./TypeSettingsEditor";
import { SessionsView, viewFromAddress } from "../operations/View";
import { ArchivedSessionsTab } from "./ArchivedSessionsTab";
import { SessionHooksTab } from "./SessionHooksTab";
import { messageOf } from "../../lib/Errors";
import { show } from "../../lib/Json";
import { useHashPath } from "../../router/Router";
import { formatBytes, formatTime } from "../../lib/Format";


export const Problem = ({ error }: { error: unknown }) => (
  <ProblemAlert message={messageOf(error)} />
);

const MODE_LABEL = { tauri: "Desktop engine", browser: "Browser (remote server)", demo: "Demo" } as const;

const LINK_TEXT: Readonly<Record<HostLink, string>> = { [HostLink.Checking]: "Checking the engine", [HostLink.Failed]: "Engine not reachable", [HostLink.Reachable]: "Engine reachable" };

function Connection({ host }: { host: QueryFacts & { error: unknown; refetch: () => unknown } }) {
  const connection = useConnection();
  const state = hostLinkOf(host);
  return (
    <SettingsCategory title="Connection" description="Where this app gets its data, and whether the engine answers.">
      <SettingsGroup>
        <SettingsFact label="Mode">
          {connection.mode === "demo" ? <Badge variant="outline" className="mr-2 border-amber-600 text-amber-700 dark:border-amber-400 dark:text-amber-400">Demo data</Badge> : null}
          {MODE_LABEL[connection.mode]}
        </SettingsFact>
        <SettingsFact label="Connected to">{connection.label}</SettingsFact>
        <SettingsRow label="State" below={state === HostLink.Failed ? <Problem error={host.error} /> : undefined}>
          <span data-slot="connection-state" data-state={state} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            {state === HostLink.Checking ? <Spinner className="size-3.5" /> : null}
            {LINK_TEXT[state]}
          </span>
          {state === HostLink.Failed ? <Button type="button" size="sm" variant="outline" onClick={() => void host.refetch()}>Retry</Button> : null}
        </SettingsRow>
      </SettingsGroup>
    </SettingsCategory>
  );
}

export function Host({ report, explainKey }: { report: MethodResult<"config.doctor"> | null; explainKey: string | null }) {
  const client = useClient();
  const host = useQuery({ queryKey: keys.config.describe, queryFn: () => client.config.describe({}) });
  const data = host.data;
  return (
    <div className="flex flex-col gap-8">
      <Connection host={host} />
      <HostFacts data={data} />
      {report === null ? null : <Doctor report={report} />}
      <Explain key={explainKey ?? ""} initialKey={explainKey} />
    </div>
  );
}

function HostFacts({ data }: { data: MethodResult<"config.describe"> | undefined }) {
  return (
    <SettingsCategory title="Host" description="What the engine is made of.">
      {data === undefined ? null : (
        <SettingsGroup>
          <SettingsFact label="Storage">{`${data.storage}${data.concurrentUnits ? "" : " (one unit at a time)"}`}</SettingsFact>
          <SettingsFact label="Tenant">{data.tenant}</SettingsFact>
          <SettingsFact label="Embedding">{data.embedding}</SettingsFact>
          <SettingsFact label="Files">{data.files}</SettingsFact>
          <SettingsFact label="Extractors">{data.extractors}</SettingsFact>
          <SettingsFact label="Loops">{data.loops.join(", ")}</SettingsFact>
        </SettingsGroup>
      )}
    </SettingsCategory>
  );
}

function Explain({ initialKey }: { initialKey: string | null }) {
  const client = useClient();
  const [key, setKey] = useState(initialKey ?? "");
  const [asked, setAsked] = useState<string | null>(initialKey);
  const known = useQuery({ queryKey: keys.config.keys, queryFn: () => client.config.keys({}) });
  const explained = useQuery({ queryKey: keys.config.explain(asked ?? "", "chat"), queryFn: () => client.config.explain({ key: asked! }), enabled: asked !== null, retry: false });
  const options = [...(known.data?.keys ?? []), ...(known.data?.hostKeys ?? [])];
  const data = explained.data;
  return (
    <SettingsCategory title="Where a setting comes from" description="Name a setting to see its value, the layer it comes from and every layer that offered one.">
      <SettingsGroup>
        <SettingsRow label="Setting" htmlFor="explain-key">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (key.trim() !== "") {
                setAsked(key.trim());
              }
            }}
          >
            <Input id="explain-key" className="w-72 max-w-full" aria-label="Setting" list="setting-keys" placeholder="agent.budget.maxSteps" value={key} onChange={(event) => setKey(event.target.value)} />
            <datalist id="setting-keys">
              {options.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
            <Button type="submit">Explain</Button>
          </form>
        </SettingsRow>
        {explained.isError || data !== undefined ? (
          <div className="flex flex-col gap-3 px-4 py-3" aria-label="Explanation">
            {explained.isError ? <Problem error={explained.error} /> : null}
            {data === undefined ? null : (
              <>
                <p className="text-sm">
                  <code className="font-mono text-xs">{data.key}</code> is <strong>{showSetting(data.key, data.value)}</strong>, from the {LAYER_LABEL[data.layer]} ({data.origin}).
                </p>
                <Accordion multiple defaultValue={data.offered.map((layer) => `${layer.layer}/${layer.origin}`)}>
                  {data.offered.map((layer) => (
                    <AccordionItem key={`${layer.layer}/${layer.origin}`} value={`${layer.layer}/${layer.origin}`} data-applied={layer.applied}>
                      <AccordionTrigger>
                        <span>
                          {LAYER_LABEL[layer.layer]} <span className="text-muted-foreground">({layer.origin}){layer.applied ? ", used" : ", overridden"}</span>
                        </span>
                      </AccordionTrigger>
                      <AccordionContent>
                        <CodeText>{showSetting(data.key, layer.value)}</CodeText>
                      </AccordionContent>
                    </AccordionItem>
                  ))}
                </Accordion>
              </>
            )}
          </div>
        ) : null}
      </SettingsGroup>
    </SettingsCategory>
  );
}

function FlagToggle({ name, label, help, disabled }: { name: FlagName; label: string; help: string; disabled?: boolean }) {
  const value = useFlag(name);
  return (
    <SettingsRow label={label} description={help}>
      <Switch aria-label={label} checked={value} disabled={disabled} onCheckedChange={(checked) => setFlag(name, checked)} />
    </SettingsRow>
  );
}

function Warning({ children }: { children: string }) {
  return (
    <Alert>
      <AlertTitle>Warning</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function Doctor({ report }: { report: MethodResult<"config.doctor"> }) {
  const { other } = splitWarnings(report.warnings);
  return (
    <SettingsCategory title="Doctor" description="What the host reports about itself.">
      {report.missing.length === 0 ? (
        <SettingsGroup>
          <SettingsRow label="Every required part is in place" />
        </SettingsGroup>
      ) : (
        <Alert variant="destructive">
          <AlertTitle>Something required is missing</AlertTitle>
          <AlertDescription>Missing: {report.missing.join(", ")}</AlertDescription>
        </Alert>
      )}
      <SettingsGroup>
        {report.seams.map((seam) => (
          <SettingsFact key={seam.key} label={`${seam.key}${seam.required ? " (required)" : ""}`}>{seam.provider}</SettingsFact>
        ))}
        <SettingsFact label="Models">{`${report.models.count} models, ${report.models.unpriced} without a price`}</SettingsFact>
        <SettingsFact label="Prompts">{`${report.prompts.length} prompts, ${report.prompts.filter((prompt) => prompt.source === "config").length} from your config`}</SettingsFact>
      </SettingsGroup>
      {other.map((warning) => (
        <Warning key={warning}>{warning}</Warning>
      ))}
    </SettingsCategory>
  );
}

export function FilesAndEmbedding({ report }: { report: MethodResult<"config.doctor"> }) {
  return (
    <SettingsCategory title="Files and embedding" description="How attached files are read and how the engine searches by meaning.">
      <SettingsGroup>
        <SettingsFact label="Embedding">{report.embedding.mode === "none" ? "none: search by words only" : `${report.embedding.model ?? "a model"}${report.embedding.dimensions === null ? "" : `, ${report.embedding.dimensions} dimensions`}`}</SettingsFact>
        <SettingsFact label="Files">{report.files.kind}</SettingsFact>
        <SettingsFact label="Limits">{Object.entries(report.files.limits).map(([name, value]) => `${name} ${name.toLowerCase().includes("bytes") && typeof value === "number" ? formatBytes(value) : show(value)}`).join(", ") || "none set"}</SettingsFact>
        <SettingsFact label="Being read">{Object.entries(report.files.ingest.byState).map(([state, count]) => `${state} ${show(count)}`).join(", ") || "no files"}</SettingsFact>
      </SettingsGroup>
    </SettingsCategory>
  );
}

export function Experimental({ warnings }: { warnings: readonly string[] | null }) {
  const dock = useFlag("dockEnabled");
  return (
    <div className="flex flex-col gap-8" aria-label="Experimental" role="region">
      {warnings === null || warnings.length === 0 ? null : (
        <SettingsCategory title="Experimental parts" description="Parts the host loaded that are not settled yet.">
          <div className="flex flex-col gap-3">
            {warnings.map((warning) => <Warning key={warning}>{warning}</Warning>)}
          </div>
        </SettingsCategory>
      )}
      <SettingsCategory title={warnings === null ? "Options of this app" : "Options"} description={warnings === null ? "These options belong to this app only." : "Plugins are chosen in the plugins file of the host. These options belong to this app only."}>
        <SettingsGroup>
          <LanguageSettings />
          {FLAGS.map((flag) => (
            <FlagToggle key={flag.name} name={flag.name} label={flag.label} help={flag.help} disabled={flag.disabled} />
          ))}
        </SettingsGroup>
        {warnings !== null && warnings.length === 0 ? <p className="px-1 text-sm text-muted-foreground">No experimental part is loaded.</p> : null}
      </SettingsCategory>
      {dock ? <KeyboardShortcuts /> : null}
    </div>
  );
}

function NewSessionModelCategory() {
  const prefs = useNewSessionModelPrefs();
  const offerings = useOfferings();
  const chatOfferings = (offerings.data ?? []).filter((offering) => !isNonChatOffering(offering));
  const entries = chatOfferings.map(entryOf);
  const defaultAddress = resolvedModel("", null, chatOfferings);
  return (
    <SettingsCategory title="New sessions" description="Which model the composer starts on when you open a new session. When off, the last selected harness, model and reasoning effort are remembered.">
      <SettingsGroup>
        <SettingsRow label="Use default model on new sessions" description="Start every new session on the chosen default model instead of remembering your last composer selection.">
          <Switch
            aria-label="Use default model on new sessions"
            checked={prefs.useDefaultModel}
            onCheckedChange={(checked) => setNewSessionModelPrefs({ useDefaultModel: checked })}
          />
        </SettingsRow>
        <SettingsRow label="Default model on new session" htmlFor="new-session-default-model" description="Used when the toggle above is active.">
          <div className="w-72 max-w-full">
            <ModelPicker
              id="new-session-default-model"
              ariaLabel="Default model on new session"
              variant="popover"
              entries={entries}
              value={prefs.defaultModel}
              emptyLabel="The model in effect"
              disabled={!prefs.useDefaultModel}
              {...(defaultAddress === "" ? {} : { defaultAddress })}
              onChange={(address) => setNewSessionModelPrefs({ defaultModel: address })}
            />
          </div>
        </SettingsRow>
      </SettingsGroup>
    </SettingsCategory>
  );
}

export function SessionTypes({ operator }: { operator: boolean }) {
  const address = useHashPath();
  const [code, setCode] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const view = operator ? viewFromAddress(address) : SessionsView.Hooks;
  const searching = query.trim() !== "" && searchable(view);
  const header = <SessionsHeader address={address} view={view} operator={operator} query={query} onQuery={setQuery} />;
  if (view === SessionsView.Hooks || view === SessionsView.Archived) {
    return (
      <div className="flex flex-col gap-4" aria-label="Sessions" role="region">
        {header}
        {!operator ? <NewSessionModelCategory /> : null}
        {view === SessionsView.Hooks ? <SessionHooksTab operator={operator} /> : <ArchivedSessionsTab />}
      </div>
    );
  }
  return (
    <SettingsSearchContext.Provider value={searching ? query : ""}>
      <SessionTypeSettings view={view} header={header} searching={searching} code={code} setCode={setCode} />
    </SettingsSearchContext.Provider>
  );
}

function SessionTypeSettings({ view, header, searching, code, setCode }: { view: SessionsView; header: ReactNode; searching: boolean; code: string | null; setCode: (code: string | null) => void }) {
  const client = useClient();
  const types = useSessionTypeList();
  const [historyOpen, setHistoryOpen] = useState(false);
  const selected = code ?? types.data?.[0]?.code ?? null;
  const stored = useQuery({ queryKey: keys.config.typeSettings(selected ?? ""), queryFn: async () => (await client.sessionTypes.settings.get({ code: selected! })).settings, enabled: selected !== null });
  const hasStored = selected !== null && stored.data !== undefined && stored.data !== null;
  const body = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(false);
  useLayoutEffect(() => {
    setEmpty(searching && body.current !== null && body.current.querySelector('[data-slot="settings-row"]') === null);
  });
  return (
    <div className="flex flex-col gap-8" aria-label="Sessions" role="region">
      {header}
      <div ref={body} className="flex flex-col gap-8">
      {types.isError ? <Problem error={types.error} /> : null}
      {stored.isError ? <Problem error={stored.error} /> : null}
      {view === SessionsView.General || searching ? <NewSessionModelCategory /> : null}
      <SettingsCategory title="Session type" description="The settings below are those of one type: every session of it starts from them.">
        <SettingsGroup>
          <SettingsRow
            label="Type"
            description={stored.data === undefined || stored.data === null ? "This type has no stored settings yet." : `Version ${stored.data.version}, saved ${formatTime(stored.data.createdAt)} by ${stored.data.createdBy ?? "unknown"}`}
          >
            <div className="w-64 max-w-full">
              <EntityPicker kind="session_types" variant="popover" ariaLabel="Session type" value={selected} onChange={setCode} />
            </div>
          </SettingsRow>
          {hasStored ? (
            <SettingsRow label="History" description="Earlier versions of these settings: compare them, or write one back as a new version.">
              <Button type="button" variant="outline" size="sm" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
                {historyOpen ? "Hide history" : "Show history"}
              </Button>
            </SettingsRow>
          ) : null}
        </SettingsGroup>
        {historyOpen && hasStored && selected !== null ? <TypeHistory code={selected} /> : null}
      </SettingsCategory>
      {selected === null || !stored.isSuccess ? null : <TypeSettingsEditor key={`${selected}:${stored.data?.version ?? 0}`} code={selected} stored={stored.data} view={view} searching={searching} />}
      </div>
      {empty ? <p role="status" className="px-1 text-sm text-muted-foreground">No setting matches your search.</p> : null}
    </div>
  );
}
