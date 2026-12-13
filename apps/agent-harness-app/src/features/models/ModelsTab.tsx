import { PlusIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { navigate, useHashPath } from "../../router/Router";
import { matchesSearch } from "../settings/Collection";
import { SettingsCategory, SettingsGroup } from "../settings/Group";
import { KIND, connectionText, fieldsOf, groupByLab, linksOfProvider, modalitiesOf, modelOfLink, nameOf, originBadge, providerOfLink, servedBy, windowOf, wireIdOf } from "./Catalogue";
import type { CatalogueRow, ModelCatalogue, RowKind } from "./Catalogue";
import { useApplyOps, useModelCatalogue, useTestConnection } from "./Hooks";
import { MODELS_VIEWS, MODELS_VIEW_LABEL, ModelsView, modelsViewFromAddress, withModelsView } from "./View";
import { RowEditor } from "./RowEditor";
import type { Editing } from "./RowEditor";

// The Models tab (Capabilities): the model catalogue in three lists, switched by a segmented control that the address keeps (`?tab=models&view=providers`):
// Models (the cards, by lab), Providers and Provider models (the links between them). Everything is written to the user layer through
// `model_catalogue.apply`; a shipped row is patched, not copied. docs/MODELS.md, docs/specs/MODELS_EDITING_PLAN.md.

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

/** A row's own buttons: Edit, and Reset when the user layer changes a shipped row (asks nothing: a reset only drops your change). */
function RowActions({ kind, row, onEdit, children }: { kind: RowKind; row: CatalogueRow; onEdit: () => void; children?: ReactNode }) {
  const apply = useApplyOps();
  return (
    <div className="flex flex-wrap items-start gap-2">
      <Button type="button" size="sm" variant="outline" aria-label={`Edit ${nameOf(row)}`} onClick={onEdit}>
        Edit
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

function Line({ row, kind, children }: { row: CatalogueRow; kind: RowKind; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between" data-row={row.id} data-kind={kind} data-origin={row.origin}>
      {children}
    </div>
  );
}

function ModelsList({ catalogue, onEdit }: { catalogue: ModelCatalogue; onEdit: (editing: Editing) => void }) {
  const [search, setSearch] = useState("");
  const groups = groupByLab(catalogue, search);
  return (
    <div className="flex flex-col gap-6" data-slot="models-view">
      <div role="toolbar" aria-label="Model tools" className="flex h-(--chrome-height) shrink-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0">
        <Input className="h-(--chrome-control-height) min-w-24" aria-label="Search models" type="search" placeholder="Search models" value={search} onChange={(event) => setSearch(event.target.value)} />
        <Button type="button" onClick={() => onEdit({ kind: KIND.Model, id: null })}>
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          Add model
        </Button>
      </div>
      {groups.length === 0 ? <p className="px-1 text-sm text-muted-foreground">No model matches.</p> : null}
      {groups.map((group) => (
        <SettingsCategory key={group.id} title={group.name}>
          <SettingsGroup>
            {group.models.map((row) => {
              const serving = servedBy(catalogue, row.id);
              return (
                <Line key={row.id} row={row} kind={KIND.Model}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{nameOf(row)}</span>
                      <Badges row={row} />
                    </div>
                    <p className="font-mono text-xs text-muted-foreground">{row.id}</p>
                    <p className="text-sm text-muted-foreground">
                      {[windowOf(row) === "" ? null : `${windowOf(row)} window`, modalitiesOf(row) === "" ? null : modalitiesOf(row), `served by ${serving} ${serving === 1 ? "provider" : "providers"}`].filter((one) => one !== null).join(" · ")}
                    </p>
                    {row.refused === null ? null : <p className="text-sm text-destructive">{row.refused}</p>}
                  </div>
                  <RowActions kind={KIND.Model} row={row} onEdit={() => onEdit({ kind: KIND.Model, id: row.id })}>
                    <Button type="button" size="sm" variant="outline" aria-label={`Serve ${nameOf(row)} from a provider`} onClick={() => onEdit({ kind: KIND.Link, id: null, preset: { model: row.id } })}>
                      Serve it from…
                    </Button>
                  </RowActions>
                </Line>
              );
            })}
          </SettingsGroup>
        </SettingsCategory>
      ))}
    </div>
  );
}

function ProvidersList({ catalogue, onEdit }: { catalogue: ModelCatalogue; onEdit: (editing: Editing) => void }) {
  return (
    <div className="flex flex-col gap-4" data-slot="providers-view">
      <div role="toolbar" aria-label="Provider tools" className="flex h-(--chrome-height) shrink-0 items-center overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0">
        <Button type="button" onClick={() => onEdit({ kind: KIND.Provider, id: null })}>
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          Add provider
        </Button>
      </div>
      <SettingsGroup>
        {catalogue.providers.map((row) => {
          const fields = fieldsOf(row);
          const links = linksOfProvider(catalogue, row.id);
          return (
            <Line key={row.id} row={row} kind={KIND.Provider}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{row.id}</span>
                  <Badges row={row} />
                </div>
                <p className="text-sm text-muted-foreground">
                  {[String(fields["protocol"] ?? ""), connectionText(row), typeof fields["credential_ref"] === "string" ? `credential ${fields["credential_ref"]}` : ""].filter((one) => one !== "").join(" · ")}
                </p>
                {row.refused === null ? null : <p className="text-sm text-destructive">{row.refused}</p>}
                <p className="mt-1 text-xs text-muted-foreground" aria-label={`Provider models of ${row.id}`}>
                  {links.length === 0 ? "No provider models." : links.map((one) => wireIdOf(one.id)).join(", ")}
                </p>
              </div>
              <RowActions kind={KIND.Provider} row={row} onEdit={() => onEdit({ kind: KIND.Provider, id: row.id })}>
                <TestButton target={{ provider: row.id }} label="Test connection" />
              </RowActions>
            </Line>
          );
        })}
      </SettingsGroup>
    </div>
  );
}

function LinksList({ catalogue, onEdit }: { catalogue: ModelCatalogue; onEdit: (editing: Editing) => void }) {
  const [search, setSearch] = useState("");
  const shown = catalogue.links.filter((row) => matchesSearch(search, row.id, nameOf(modelOfLink(catalogue, row) ?? row)));
  return (
    <div className="flex flex-col gap-4" data-slot="links-view">
      <div role="toolbar" aria-label="Provider model tools" className="flex h-(--chrome-height) shrink-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0">
        <Input className="h-(--chrome-control-height) min-w-24" aria-label="Search provider models" type="search" placeholder="Search provider models" value={search} onChange={(event) => setSearch(event.target.value)} />
        <Button type="button" onClick={() => onEdit({ kind: KIND.Link, id: null })}>
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          Add provider model
        </Button>
      </div>
      <SettingsGroup>
        {shown.map((row) => {
          const model = modelOfLink(catalogue, row);
          const key = fieldsOf(row)["key"];
          return (
            <Line key={row.id} row={row} kind={KIND.Link}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-medium">{row.id}</span>
                  <Badges row={row} />
                </div>
                <p className="text-sm text-muted-foreground">
                  {[`provider ${providerOfLink(row.id)}`, model === undefined ? "complete on its own" : nameOf(model), typeof key === "string" ? `key ${key}` : ""].filter((one) => one !== "").join(" · ")}
                </p>
                {row.refused === null ? null : <p className="text-sm text-destructive">{row.refused}</p>}
              </div>
              <RowActions kind={KIND.Link} row={row} onEdit={() => onEdit({ kind: KIND.Link, id: row.id })}>
                <TestButton target={{ link: row.id }} label="Test" />
              </RowActions>
            </Line>
          );
        })}
      </SettingsGroup>
      {shown.length === 0 ? <p className="px-1 text-sm text-muted-foreground">No provider model matches.</p> : null}
    </div>
  );
}

export function ModelsTab() {
  const address = useHashPath();
  const view = modelsViewFromAddress(address);
  const catalogue = useModelCatalogue();
  const [editing, setEditing] = useState<Editing | null>(null);
  // an edit that points at another list (Serve it from…) opens in that view
  const open = (next: Editing): void => {
    setEditing(next);
    const target = next.kind === KIND.Model ? ModelsView.Models : next.kind === KIND.Provider ? ModelsView.Providers : ModelsView.ProviderModels;
    if (target !== view) {
      navigate(withModelsView(address, target));
    }
  };
  return (
    <div className="flex flex-col gap-6" aria-label="Models" role="region">
      <ModelsViewToggle address={address} />
      {catalogue.isError ? <ProblemAlert message={messageOf(catalogue.error)} /> : null}
      {catalogue.isPending ? <Spinner className="size-4" /> : null}
      {catalogue.isSuccess ? (
        <>
          {editing === null ? null : <RowEditor key={`${editing.kind}:${editing.id ?? "new"}`} catalogue={catalogue.data} editing={editing} onClose={() => setEditing(null)} />}
          {view === ModelsView.Models ? <ModelsList catalogue={catalogue.data} onEdit={open} /> : null}
          {view === ModelsView.Providers ? <ProvidersList catalogue={catalogue.data} onEdit={open} /> : null}
          {view === ModelsView.ProviderModels ? <LinksList catalogue={catalogue.data} onEdit={open} /> : null}
        </>
      ) : null}
    </div>
  );
}
