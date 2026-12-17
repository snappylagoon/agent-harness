import { useReducer, useState } from "react";
import type { Dispatch, ReactNode } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { navigate, useHashPath } from "../../router/Router";
import { matchesSearch } from "../settings/Collection";
import { CollectionCard, CollectionGrid } from "../settings/CollectionGrid";
import { CollectionToolbar, useCollectionView } from "../settings/CollectionToolbar";
import { ScrollPages } from "../settings/ScrollPages";
import { AiLabelled, AiMark } from "./AiIcon";
import { AiIconScope } from "./AiIcons";
import { KIND, connectionText, fieldsOf, groupByLab, labOf, linkModelId, linksOfProvider, modalitiesOf, modelOfLink, nameOf, originBadge, providerOfLink, servedBy, windowOf, wireIdOf } from "./Catalogue";
import type { CatalogueRow, ModelCatalogue } from "./Catalogue";
import { useApplyOps, useModelCatalogue, useTestConnection } from "./Hooks";
import { CLOSED, DialogEvent, isEditable, reduceRowDialog } from "./RowDialog";
import type { RowDialogEvent, RowTarget } from "./RowDialog";

type RowKind = RowTarget["kind"];
import { RowDialogs } from "./RowDialogs";
import { MODELS_VIEWS, MODELS_VIEW_LABEL, ModelsView, modelsViewFromAddress, withModelsView } from "./View";

// The Models tab (General): the model catalogue in three collections, switched by a segmented control that the address keeps (`?tab=models&view=providers`):
// Models (by lab), Providers and Provider models (the links between them). Each is a table or a grid under the shared toolbar, inside `ScrollPages` (the header is locked,
// the body scrolls). A click on a row or card opens the editor, or the read-only view for a row that cannot be edited; the form and the view are dialogs, driven by one
// reducer (`RowDialog.ts`). Everything is written to the user layer through `model_catalogue.apply`; a shipped row is patched, not copied. docs/MODELS.md, docs/specs/MODELS_EDITING_PLAN.md.

/** The segmented control that picks the view; the choice is the address, so a link opens the same view. */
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

/** Tests a provider's or a link's connection and says what each check found. It calls no model. */
function TestButton({ target, label }: { target: { readonly provider: string } | { readonly link: string }; label: string }) {
  const test = useTestConnection();
  return (
    <div className="flex flex-col gap-1">
      <Button type="button" size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate(target)}>
        {test.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
        {label}
      </Button>
      {test.isError ? <ProblemAlert message={messageOf(test.error)} /> : null}
      {test.data === undefined ? null : (
        <ul className="text-xs" aria-label="Checks" data-ok={test.data.ok}>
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

/** A row's own buttons: Edit (a row that can be edited), View, and Reset when the user layer changes a shipped row (asks nothing: a reset only drops your change). */
function RowActions({ kind, row, show, children }: { kind: RowKind; row: CatalogueRow; show: Show; children?: ReactNode }) {
  const apply = useApplyOps();
  const target: RowTarget = { kind: kind, id: row.id };
  return (
    <div className="flex flex-wrap items-start gap-2">
      {isEditable(row) ? (
        <Button type="button" size="sm" variant="outline" aria-label={`Edit ${nameOf(row)}`} onClick={() => show.open(target)}>
          Edit
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="outline" aria-label={`View ${nameOf(row)}`} onClick={() => show.view(target)}>
        View
      </Button>
      {row.origin === "patched" ? (
        <Button type="button" size="sm" variant="outline" aria-label={`Reset ${nameOf(row)}`} disabled={apply.isPending} onClick={() => apply.mutate([{ kind, op: "reset", id: row.id }], { onSuccess: () => notifySuccess(`Reset ${row.id}`) })}>
          Reset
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

/** The name of a row as the one tab stop of its table row or card: Enter does what a click on the rest of the row does. */
function NameButton({ row, kind, show, mono = false, children }: { row: CatalogueRow; kind: RowKind; show: Show; mono?: boolean; children: ReactNode }) {
  const target: RowTarget = { kind: kind, id: row.id };
  return (
    <button type="button" className={`text-left font-medium break-all hover:underline focus-visible:underline focus-visible:outline-none ${mono ? "font-mono text-sm" : ""}`} onClick={() => (isEditable(row) ? show.open(target) : show.view(target))}>
      {children}
    </button>
  );
}

/** What a row-click does: the editor for a row that can be edited, else the view. */
const activate = (show: Show, kind: RowKind, row: CatalogueRow) => (): void => {
  const target: RowTarget = { kind: kind, id: row.id };
  (isEditable(row) ? show.open : show.view)(target);
};

const rowData = (row: CatalogueRow, kind: RowKind) => ({ "data-row": row.id, "data-kind": kind, "data-origin": row.origin });

const joined = (parts: readonly (string | null)[]): string => parts.filter((one) => one !== null && one !== "").join(" · ");

/** The two shapes of one collection, with what differs: the head cells, the row cells and the card body. */
type Shape<T> = {
  readonly label: string;
  readonly head: readonly string[];
  readonly kind: RowKind;
  readonly rowOf: (item: T) => CatalogueRow;
  readonly cells: (item: T) => ReactNode;
  readonly card: (item: T) => ReactNode;
  readonly actions: (item: T) => ReactNode;
};

function Collection<T>({ shape, items, view, show }: { shape: Shape<T>; items: readonly T[]; view: "list" | "grid"; show: Show }) {
  return (
    <ScrollPages items={items} resetKey={`${shape.label}|${items.length}`}>
      {(visible) =>
        view === "list" ? (
          <Table aria-label={`${shape.label} list`}>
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
                    <TableCell className="align-top">{shape.actions(item)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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

/** A card or a provider model: the maker's icon in front of its name and id, aligned to the top of a cell. */
const Lead = ({ id, name, children }: { id: string; name: string; children: ReactNode }) => (
  <div className="flex items-start gap-2">
    <AiMark name={name} scope={AiIconScope.Lab} modelId={id} className="mt-0.5" />
    <div className="min-w-0">{children}</div>
  </div>
);

function modelsShape(catalogue: ModelCatalogue, show: Show): Shape<ModelItem> {
  const facts = (row: CatalogueRow): string => {
    const serving = servedBy(catalogue, row.id);
    return joined([windowOf(row) === "" ? null : `${windowOf(row)} window`, modalitiesOf(row), `served by ${serving} ${serving === 1 ? "provider" : "providers"}`]);
  };
  return {
    label: "Models",
    head: ["Model", "Lab", "Facts", "State"],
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
        <Cell><Muted>{facts(row)}</Muted><Refused row={row} /></Cell>
        <Cell><span className="flex flex-wrap gap-1"><Badges row={row} /></span></Cell>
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
        <Refused row={row} />
      </>
    ),
    actions: ({ row }) => (
      <RowActions kind={KIND.Model} row={row} show={show}>
        <Button type="button" size="sm" variant="outline" aria-label={`Serve ${nameOf(row)} from a provider`} onClick={() => show.open({ kind: KIND.Link, id: null, preset: { model: row.id } })}>
          Serve it from…
        </Button>
      </RowActions>
    ),
  };
}

function providersShape(catalogue: ModelCatalogue, show: Show): Shape<CatalogueRow> {
  const how = (row: CatalogueRow): string => {
    const fields = fieldsOf(row);
    return joined([String(fields["protocol"] ?? ""), connectionText(row), typeof fields["credential_ref"] === "string" ? `credential ${fields["credential_ref"]}` : ""]);
  };
  const links = (row: CatalogueRow): string => {
    const own = linksOfProvider(catalogue, row.id);
    return own.length === 0 ? "No provider models." : own.map((one) => wireIdOf(one.id)).join(", ");
  };
  return {
    label: "Providers",
    head: ["Provider", "Connection", "Provider models", "State"],
    kind: KIND.Provider,
    rowOf: (row) => row,
    cells: (row) => (
      <>
        <Cell><AiLabelled name={row.id} provider={row.id} scope={AiIconScope.Provider} wrap><NameButton row={row} kind={KIND.Provider} show={show}>{row.id}</NameButton></AiLabelled></Cell>
        <Cell><Muted>{how(row)}</Muted><Refused row={row} /></Cell>
        <Cell><span className="text-xs text-muted-foreground" aria-label={`Provider models of ${row.id}`}>{links(row)}</span></Cell>
        <Cell><span className="flex flex-wrap gap-1"><Badges row={row} /></span></Cell>
      </>
    ),
    card: (row) => (
      <>
        <AiLabelled name={row.id} provider={row.id} scope={AiIconScope.Provider} wrap><NameButton row={row} kind={KIND.Provider} show={show}>{row.id}</NameButton></AiLabelled>
        <div className="flex flex-wrap gap-1"><Badges row={row} /></div>
        <Muted>{how(row)}</Muted>
        <Refused row={row} />
        <p className="text-xs text-muted-foreground" aria-label={`Provider models of ${row.id}`}>{links(row)}</p>
      </>
    ),
    actions: (row) => (
      <RowActions kind={KIND.Provider} row={row} show={show}>
        <TestButton target={{ provider: row.id }} label="Test connection" />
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
        <Cell><Muted>{joined([serves(row), key(row)])}</Muted></Cell>
        <Cell><span className="flex flex-wrap gap-1"><Badges row={row} /></span></Cell>
      </>
    ),
    card: (row) => (
      <>
        <Lead id={linkModelId(catalogue, row)} name={wireIdOf(row.id)}>
          <NameButton row={row} kind={KIND.Link} show={show} mono>{row.id}</NameButton>
        </Lead>
        <div className="flex flex-wrap gap-1"><Badges row={row} /></div>
        <AiLabelled name={providerOfLink(row.id)} provider={providerOfLink(row.id)} scope={AiIconScope.Provider} className="text-sm text-muted-foreground" />
        <Muted>{joined([`provider ${providerOfLink(row.id)}`, serves(row), key(row)])}</Muted>
        <Refused row={row} />
      </>
    ),
    actions: (row) => (
      <RowActions kind={KIND.Link} row={row} show={show}>
        <TestButton target={{ link: row.id }} label="Test" />
      </RowActions>
    ),
  };
}

/** The one collection the address names: its toolbar (search, list or grid, refresh, add) and its table or grid. The search is its own, so another view starts empty. */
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
  // an edit that points at another list (Serve it from…) opens in that view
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
