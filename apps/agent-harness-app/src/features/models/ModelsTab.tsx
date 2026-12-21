import { EyeIcon, EyeOffIcon, Layers3Icon, PencilIcon, PlugZapIcon, RotateCcwIcon, ServerIcon } from "lucide-react";
import { useReducer, useState } from "react";
import type { Dispatch, ReactNode } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { navigate, useHashPath } from "../../router/Router";
import { matchesSearch } from "../settings/Collection";
import { CollectionCard, CollectionGrid } from "../settings/CollectionGrid";
import { CollectionToolbar, useCollectionView } from "../settings/CollectionToolbar";
import { ScrollPages } from "../settings/ScrollPages";
import { SettingsAction, SettingsStatus, SettingsTable } from "../settings/SettingsTable";
import { AiLabelled, AiMark } from "./AiIcon";
import { AiIconScope } from "./AiIcons";
import { KIND, connectionText, fieldsOf, groupByLab, labOf, linkModelId, linksOfProvider, modalitiesOf, modelOfLink, nameOf, originBadge, providerOfLink, servedBy, wireIdOf } from "./Catalogue";
import type { CatalogueRow, ModelCatalogue } from "./Catalogue";
import { useApplyOps, useModelCatalogue, useTestConnection } from "./Hooks";
import { CLOSED, DialogEvent, isEditable, reduceRowDialog } from "./RowDialog";
import type { RowDialogEvent, RowTarget } from "./RowDialog";

type RowKind = RowTarget["kind"];
import { RowDialogs } from "./RowDialogs";
import { MODELS_VIEWS, MODELS_VIEW_LABEL, ModelsView, modelsViewFromAddress, withModelsView } from "./View";
import { catalogueLimits } from "./Limits";
import { LimitsView } from "./LimitsView";


export function ModelsViewToggle({ address }: { address: string }) {
  const view = modelsViewFromAddress(address);
  return (
    <ToggleGroup
      className="h-(--chrome-height) max-w-full shrink-0 items-center overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0"
      variant="outline"
      aria-label="Models view"
      value={[view]}
      onValueChange={(next) => {
        const [picked] = next;
        if (picked !== undefined && picked !== view) {
          navigate(withModelsView(address, picked as ModelsView));
        }
      }}
    >
      {MODELS_VIEWS.map((one) => (
        <ToggleGroupItem key={one} value={one} aria-label={MODELS_VIEW_LABEL[one]}>
          {MODELS_VIEW_LABEL[one]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function TestButton({ target, label, compact = false }: { target: { readonly provider: string } | { readonly link: string }; label: string; compact?: boolean }) {
  const test = useTestConnection();
  return (
    <div className="flex min-w-0 flex-col items-end gap-1">
      <Button type="button" size={compact ? "icon-sm" : "sm"} variant="outline" title={compact ? label : undefined} aria-label={label} disabled={test.isPending} onClick={() => test.mutate(target)}>
        {test.isPending ? <Spinner className="size-3.5" /> : compact ? <PlugZapIcon aria-hidden /> : null}
        {compact ? null : label}
      </Button>
      {test.isError ? <ProblemAlert message={messageOf(test.error)} /> : null}
      {test.data === undefined ? null : (
        <ul className="text-xs whitespace-normal [overflow-wrap:anywhere]" aria-label="Checks" data-ok={test.data.ok}>
          {test.data.checks.map((check) => (
            <li key={check.name} data-ok={check.ok}>
              {check.ok ? "Passed" : "Failed"}: {check.name} ({check.detail})
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Open = (target: RowTarget) => void;
type Show = { readonly open: Open; readonly view: Open };

function RowActions({ kind, row, show, children, compact = false }: { kind: RowKind; row: CatalogueRow; show: Show; children?: ReactNode; compact?: boolean }) {
  const apply = useApplyOps();
  const target: RowTarget = { kind: kind, id: row.id };
  const size = compact ? "icon-sm" : "sm";
  return (
    <div className={compact ? "flex flex-wrap items-start justify-end gap-1" : "flex flex-wrap items-start gap-2"}>
      {isEditable(row) ? (
        <Button type="button" size={size} variant="outline" title={compact ? "Edit" : undefined} aria-label={`Edit ${nameOf(row)}`} onClick={() => show.open(target)}>
          {compact ? <PencilIcon aria-hidden /> : "Edit"}
        </Button>
      ) : null}
      <Button type="button" size={size} variant="outline" title={compact ? "View" : undefined} aria-label={`View ${nameOf(row)}`} onClick={() => show.view(target)}>
        {compact ? <EyeIcon aria-hidden /> : "View"}
      </Button>
      {row.origin === "patched" ? (
        <Button type="button" size={size} variant="outline" title={compact ? "Reset" : undefined} aria-label={`Reset ${nameOf(row)}`} disabled={apply.isPending} onClick={() => apply.mutate([{ kind, op: "reset", id: row.id }], { onSuccess: () => notifySuccess(`Reset ${row.id}`) })}>
          {compact ? <RotateCcwIcon aria-hidden /> : "Reset"}
        </Button>
      ) : null}
      {children}
      {apply.isError ? <ProblemAlert message={messageOf(apply.error)} /> : null}
    </div>
  );
}

function Badges({ row }: { row: CatalogueRow }) {
  const origin = originBadge(row);
  return (
    <>
      {origin === null ? null : <Badge variant={origin === "Patched" ? "secondary" : "outline"}>{origin}</Badge>}
      {row.hidden ? <Badge variant="outline">Hidden</Badge> : !row.enabled ? <Badge variant="outline">Off</Badge> : null}
      {row.refused === null ? null : <Badge variant="destructive" title={row.refused}>Refused</Badge>}
    </>
  );
}

function CatalogueState({ row }: { readonly row: CatalogueRow }) {
  const label = row.refused !== null ? "Refused" : row.hidden ? "Hidden" : row.enabled ? "Enabled" : "Off";
  const origin = originBadge(row);
  return (
    <span className="flex flex-wrap items-center gap-1">
      <SettingsStatus label={label} tone={row.refused !== null ? "bad" : row.enabled && !row.hidden ? "ok" : "idle"} title={row.refused ?? undefined} {...(label === "Hidden" ? { icon: EyeOffIcon } : {})} />
      {origin === null ? null : <Badge variant={origin === "Patched" ? "secondary" : "outline"}>{origin}</Badge>}
    </span>
  );
}

function NameButton({ row, kind, show, mono = false, children }: { row: CatalogueRow; kind: RowKind; show: Show; mono?: boolean; children: ReactNode }) {
  const target: RowTarget = { kind: kind, id: row.id };
  return (
    <button type="button" className={`text-left font-medium [overflow-wrap:anywhere] hover:underline focus-visible:underline focus-visible:outline-none ${mono ? "font-mono text-sm" : ""}`} onClick={() => (isEditable(row) ? show.open(target) : show.view(target))}>
      {children}
    </button>
  );
}

const activate = (show: Show, kind: RowKind, row: CatalogueRow) => (): void => {
  const target: RowTarget = { kind: kind, id: row.id };
  (isEditable(row) ? show.open : show.view)(target);
};

const rowData = (row: CatalogueRow, kind: RowKind) => ({ "data-row": row.id, "data-kind": kind, "data-origin": row.origin });

const joined = (parts: readonly (string | null)[]): string => parts.filter((one) => one !== null && one !== "").join(" · ");

type Shape<T> = {
  readonly label: string;
  readonly head: readonly string[];
  readonly widths: readonly string[];
  readonly kind: RowKind;
  readonly rowOf: (item: T) => CatalogueRow;
  readonly cells: (item: T) => ReactNode;
  readonly card: (item: T) => ReactNode;
  readonly actions: (item: T, compact?: boolean) => ReactNode;
};

function Collection<T>({ shape, items, view, show }: { shape: Shape<T>; items: readonly T[]; view: "list" | "grid"; show: Show }) {
  return (
    <ScrollPages items={items} resetKey={`${shape.label}|${items.length}`}>
      {(visible) =>
        view === "list" ? (
          <SettingsTable aria-label={`${shape.label} list`} columns={shape.widths} actions>
            <TableHeader>
              <TableRow>
                {shape.head.map((one) => (
                  <TableHead key={one}>{one}</TableHead>
                ))}
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((item) => {
                const row = shape.rowOf(item);
                return (
                  <TableRow key={row.id} {...rowData(row, shape.kind)} onActivate={activate(show, shape.kind, row)}>
                    {shape.cells(item)}
                    <TableCell>{shape.actions(item, true)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </SettingsTable>
        ) : (
          <CollectionGrid aria-label={`${shape.label} grid`}>
            {visible.map((item) => {
              const row = shape.rowOf(item);
              return (
                <CollectionCard key={row.id} {...rowData(row, shape.kind)} onActivate={activate(show, shape.kind, row)}>
                  {shape.card(item)}
                  <div className="mt-auto">{shape.actions(item)}</div>
                </CollectionCard>
              );
            })}
          </CollectionGrid>
        )
      }
    </ScrollPages>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <span className="text-sm text-muted-foreground">{children}</span>;
const Refused = ({ row }: { row: CatalogueRow }) => (row.refused === null ? null : <p className="text-sm text-destructive">{row.refused}</p>);
const Cell = ({ children }: { children: ReactNode }) => <TableCell className="align-top whitespace-normal">{children}</TableCell>;

type ModelItem = { readonly row: CatalogueRow; readonly lab: string };

const Lead = ({ id, name, children }: { id: string; name: string; children: ReactNode }) => (
  <div className="flex items-start gap-2">
    <AiMark name={name} scope={AiIconScope.Lab} modelId={id} className="mt-0.5" />
    <div className="min-w-0">{children}</div>
  </div>
);

function modelsShape(catalogue: ModelCatalogue, show: Show): Shape<ModelItem> {
  const facts = (row: CatalogueRow): string => {
    const serving = servedBy(catalogue, row.id);
    return joined([modalitiesOf(row), `served by ${serving} ${serving === 1 ? "provider" : "providers"}`]);
  };
  return {
    label: "Models",
    head: ["Model", "Lab", "Facts", "State"],
    widths: ["30%", "12%", "auto", "12%", "9.5rem"],
    kind: KIND.Model,
    rowOf: (item) => item.row,
    cells: ({ row, lab }) => (
      <>
        <Cell>
          <Lead id={row.id} name={nameOf(row)}>
            <NameButton row={row} kind={KIND.Model} show={show}>{nameOf(row)}</NameButton>
            <p className="font-mono text-xs text-muted-foreground">{row.id}</p>
          </Lead>
        </Cell>
        <Cell><AiLabelled name={lab} lab={labOf(row.id)} scope={AiIconScope.Lab} wrap>{lab}</AiLabelled></Cell>
        <Cell>
          <div className="flex items-start gap-1.5">
            <Layers3Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <LimitsView limits={catalogueLimits(catalogue, row)} compact />
          </div>
          <div className="mt-1 flex items-start gap-1.5 text-xs text-muted-foreground">
            <ServerIcon aria-hidden="true" className="size-3.5 shrink-0" />
            {facts(row)}
          </div>
          <Refused row={row} />
        </Cell>
        <Cell><CatalogueState row={row} /></Cell>
      </>
    ),
    card: ({ row, lab }) => (
      <>
        <Lead id={row.id} name={nameOf(row)}>
          <NameButton row={row} kind={KIND.Model} show={show}>{nameOf(row)}</NameButton>
          <p className="font-mono text-xs text-muted-foreground">{row.id}</p>
        </Lead>
        <div className="flex flex-wrap gap-1"><Badge variant="outline">{lab}</Badge><Badges row={row} /></div>
        <Muted>{facts(row)}</Muted>
        <LimitsView limits={catalogueLimits(catalogue, row)} />
        <Refused row={row} />
      </>
    ),
    actions: ({ row }, compact) => (
      <RowActions kind={KIND.Model} row={row} show={show} compact={compact === true}>
        <SettingsAction icon={ServerIcon} label="Serve it from…" variant="outline" aria-label={`Serve ${nameOf(row)} from a provider`} onClick={() => show.open({ kind: KIND.Link, id: null, preset: { model: row.id } })} />
      </RowActions>
    ),
  };
}

function providersShape(catalogue: ModelCatalogue, show: Show): Shape<CatalogueRow> {
  const how = (row: CatalogueRow): string => {
    const fields = fieldsOf(row);
    return joined([String(fields["protocol"] ?? ""), connectionText(row), typeof fields["credential_ref"] === "string" ? `credential ${fields["credential_ref"]}` : ""]);
  };
  const links = (row: CatalogueRow): ReactNode => {
    const own = linksOfProvider(catalogue, row.id);
    return own.length === 0 ? <Muted>No provider models</Muted> : (
      <ul className="flex flex-wrap gap-1.5" aria-label={`Provider models of ${row.id}`}>
        {own.map((link) => {
          const wireId = wireIdOf(link.id);
          const model = modelOfLink(catalogue, link);
          const label = model === undefined ? wireId : nameOf(model);
          return (
            <li key={link.id} className="min-w-0 max-w-full">
              <button type="button" title={wireId} className="flex max-w-full rounded-md border px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring" onClick={activate(show, KIND.Link, link)}>
                <AiLabelled name={label} modelId={linkModelId(catalogue, link)} scope={AiIconScope.Lab} wrap>
                  <span className="block">{label}</span>
                  {label === wireId ? null : <span className="block text-muted-foreground">{wireId}</span>}
                </AiLabelled>
              </button>
            </li>
          );
        })}
      </ul>
    );
  };
  return {
    label: "Providers",
    head: ["Provider", "Connection", "Provider models", "State"],
    widths: ["17%", "22%", "auto", "13%", "9.5rem"],
    kind: KIND.Provider,
    rowOf: (row) => row,
    cells: (row) => (
      <>
        <Cell><AiLabelled name={row.id} provider={row.id} scope={AiIconScope.Provider} wrap><NameButton row={row} kind={KIND.Provider} show={show}>{row.id}</NameButton></AiLabelled></Cell>
        <Cell><div className="[overflow-wrap:anywhere]"><Muted>{how(row)}</Muted><Refused row={row} /></div></Cell>
        <Cell>{links(row)}</Cell>
        <Cell><CatalogueState row={row} /></Cell>
      </>
    ),
    card: (row) => (
      <>
        <AiLabelled name={row.id} provider={row.id} scope={AiIconScope.Provider} wrap><NameButton row={row} kind={KIND.Provider} show={show}>{row.id}</NameButton></AiLabelled>
        <CatalogueState row={row} />
        <Muted>{how(row)}</Muted>
        <Refused row={row} />
        {links(row)}
      </>
    ),
    actions: (row, compact) => (
      <RowActions kind={KIND.Provider} row={row} show={show} compact={compact === true}>
        <TestButton target={{ provider: row.id }} label="Test connection" compact={compact === true} />
      </RowActions>
    ),
  };
}

function linksShape(catalogue: ModelCatalogue, show: Show): Shape<CatalogueRow> {
  const serves = (row: CatalogueRow): string => {
    const model = modelOfLink(catalogue, row);
    return model === undefined ? "complete on its own" : nameOf(model);
  };
  const key = (row: CatalogueRow): string => {
    const value = fieldsOf(row)["key"];
    return typeof value === "string" ? `key ${value}` : "";
  };
  return {
    label: "Provider models",
    head: ["Provider model", "Provider", "Model", "State"],
    widths: ["auto", "16%", "26%", "14%", "9.5rem"],
    kind: KIND.Link,
    rowOf: (row) => row,
    cells: (row) => (
      <>
        <Cell>
          <Lead id={linkModelId(catalogue, row)} name={wireIdOf(row.id)}>
            <NameButton row={row} kind={KIND.Link} show={show} mono>{row.id}</NameButton>
            <Refused row={row} />
          </Lead>
        </Cell>
        <Cell><AiLabelled name={providerOfLink(row.id)} provider={providerOfLink(row.id)} scope={AiIconScope.Provider} wrap /></Cell>
        <Cell><Muted>{joined([serves(row), key(row)])}</Muted><LimitsView limits={catalogueLimits(catalogue, row)} compact /></Cell>
        <Cell><CatalogueState row={row} /></Cell>
      </>
    ),
    card: (row) => (
      <>
        <Lead id={linkModelId(catalogue, row)} name={wireIdOf(row.id)}>
          <NameButton row={row} kind={KIND.Link} show={show} mono>{row.id}</NameButton>
        </Lead>
        <CatalogueState row={row} />
        <AiLabelled name={providerOfLink(row.id)} provider={providerOfLink(row.id)} scope={AiIconScope.Provider} className="text-sm text-muted-foreground" />
        <Muted>{joined([`provider ${providerOfLink(row.id)}`, serves(row), key(row)])}</Muted>
        <LimitsView limits={catalogueLimits(catalogue, row)} />
        <Refused row={row} />
      </>
    ),
    actions: (row, compact) => (
      <RowActions kind={KIND.Link} row={row} show={show} compact={compact === true}>
        <TestButton target={{ link: row.id }} label="Test" compact={compact === true} />
      </RowActions>
    ),
  };
}

function ModelsPane({ view, catalogue, show, refresh, refreshing }: { view: ModelsView; catalogue: ModelCatalogue; show: Show; refresh: () => void; refreshing: boolean }) {
  const [search, setSearch] = useState("");
  const [mode, setMode] = useCollectionView("models");
  const [more, empty] =
    view === ModelsView.Models
      ? [{ noun: "models", label: "Add model", target: { kind: KIND.Model, id: null } as RowTarget }, "No model matches."]
      : view === ModelsView.Providers
        ? [{ noun: "providers", label: "Add provider", target: { kind: KIND.Provider, id: null } as RowTarget }, "No provider matches."]
        : [{ noun: "provider models", label: "Add provider model", target: { kind: KIND.Link, id: null } as RowTarget }, "No provider model matches."];
  const models: ModelItem[] = view === ModelsView.Models ? groupByLab(catalogue, search).flatMap((group) => group.models.map((row) => ({ row, lab: group.name }))) : [];
  const providers = catalogue.providers.filter((row) => matchesSearch(search, row.id, String(fieldsOf(row)["protocol"] ?? "")));
  const links = catalogue.links.filter((row) => matchesSearch(search, row.id, nameOf(modelOfLink(catalogue, row) ?? row)));
  const count = view === ModelsView.Models ? models.length : view === ModelsView.Providers ? providers.length : links.length;
  return (
    <>
      <CollectionToolbar noun={more.noun} search={search} onSearch={setSearch} view={mode} onView={setMode} newLabel={more.label} onNew={() => show.open(more.target)} onRefresh={refresh} refreshing={refreshing} />
      {count === 0 ? <p className="px-1 text-sm text-muted-foreground">{empty}</p> : null}
      {count === 0 ? null : view === ModelsView.Models ? (
        <Collection shape={modelsShape(catalogue, show)} items={models} view={mode} show={show} />
      ) : view === ModelsView.Providers ? (
        <Collection shape={providersShape(catalogue, show)} items={providers} view={mode} show={show} />
      ) : (
        <Collection shape={linksShape(catalogue, show)} items={links} view={mode} show={show} />
      )}
    </>
  );
}

export function ModelsTab() {
  const address = useHashPath();
  const view = modelsViewFromAddress(address);
  const catalogue = useModelCatalogue();
  const [dialog, dispatch]: [ReturnType<typeof reduceRowDialog>, Dispatch<RowDialogEvent>] = useReducer(reduceRowDialog, CLOSED);
  const open: Open = (next) => {
    dispatch({ type: DialogEvent.Edit, target: next });
    const target = next.kind === KIND.Model ? ModelsView.Models : next.kind === KIND.Provider ? ModelsView.Providers : ModelsView.ProviderModels;
    if (target !== view) {
      navigate(withModelsView(address, target));
    }
  };
  const show: Show = { open, view: (target) => dispatch({ type: DialogEvent.View, target }) };
  return (
    <div className="flex flex-col gap-3" aria-label="Models" role="region">
      <ModelsViewToggle address={address} />
      {catalogue.isError ? <ProblemAlert message={messageOf(catalogue.error)} /> : null}
      {catalogue.isPending ? <Spinner className="size-4" /> : null}
      {catalogue.isSuccess ? (
        <>
          <ModelsPane key={view} view={view} catalogue={catalogue.data} show={show} refresh={() => void catalogue.refetch()} refreshing={catalogue.isFetching} />
          <RowDialogs catalogue={catalogue.data} state={dialog} dispatch={dispatch} />
        </>
      ) : null}
    </div>
  );
}
