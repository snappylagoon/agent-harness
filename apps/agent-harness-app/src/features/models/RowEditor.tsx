import { useEffect, useRef, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DocumentView, DocumentViewSwitch, YamlPreview } from "@/components/ui/document-view";
import { Input } from "@/components/ui/input";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { SettingsCategory, SettingsGroup } from "../settings/Group";
import { mergeDicts } from "../settings/TypeSettings";
import { KIND, fieldsOf, labOf, nameOf, providerOfLink } from "./Catalogue";
import type { CatalogueRow, ModelCatalogue, RowKind } from "./Catalogue";
import { FieldKind, LINK_OWN_FIELDS, MODEL_FIELDS, PROVIDER_FIELDS, buildPatch, getAt, initialDraft, isLocked, splitNulls } from "./Fields";
import type { Dict, FieldSpec } from "./Fields";
import type { CatalogueOp } from "./Hooks";
import { withDefaultText } from "../../lib/Defaults";
import { LAYER_NAME, LINK_FIELDS, inheritedView } from "./Inherit";
import type { RowTarget } from "./RowDialog";
import { toPreviewYaml } from "../../lib/PreviewYaml";


export type Editing = RowTarget;

const ID_SHAPE: Readonly<Record<"model" | "provider", { readonly pattern: RegExp; readonly say: string }>> = {
  model: { pattern: /^[a-z0-9][a-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.:-]*$/, say: "The id is the lab and the model, such as acme/model-1." },
  provider: { pattern: /^[a-z0-9][a-z0-9_-]*$/, say: "The id is lowercase letters, digits, - and _." },
};

const fieldsOfKind = (kind: Editing["kind"]): readonly FieldSpec[] => (kind === KIND.Model ? MODEL_FIELDS : kind === KIND.Provider ? PROVIDER_FIELDS : [...LINK_OWN_FIELDS, ...LINK_FIELDS]);
const rowsOfKind = (catalogue: ModelCatalogue, kind: Editing["kind"]): readonly CatalogueRow[] => (kind === KIND.Model ? catalogue.models : kind === KIND.Provider ? catalogue.providers : catalogue.links);

function missing(kind: Editing["kind"], patch: Dict): string[] {
  if (kind === KIND.Model) {
    return [
      ...(getAt(patch, ["name"]) === undefined ? ["A model needs a name."] : []),
      ...(getAt(patch, ["architecture", "input_modalities"]) === undefined || getAt(patch, ["architecture", "output_modalities"]) === undefined ? ["A model needs its input and output modalities."] : []),
    ];
  }
  if (kind === KIND.Provider) {
    return getAt(patch, ["protocol"]) === undefined ? ["A provider needs a protocol."] : [];
  }
  return getAt(patch, ["model"]) === undefined && getAt(patch, ["context_length"]) === undefined ? ["A provider model needs a model, or its own window when it stands alone."] : [];
}

export function opsOf(kind: RowKind, id: string, patch: Dict): CatalogueOp[] {
  const { set, unset } = splitNulls(patch);
  return [
    ...(Object.keys(set).length > 0 ? [{ kind, op: "upsert" as const, id, patch: set }] : []),
    ...(Object.keys(unset).length > 0 ? [{ kind, op: "unset" as const, id, patch: unset }] : []),
  ];
}

export function unsetBoolLabel(inherited: string): string {
  return inherited === "true" || inherited === "false" ? withDefaultText(inherited === "true" ? "On" : "Off") : "Not set";
}

function FieldInput({ field, id, value, onChange, locked, invalid, inherited = "" }: { field: FieldSpec; id: string; value: string; onChange: (next: string) => void; locked: boolean; invalid: boolean; inherited?: string }) {
  if (field.kind === FieldKind.Bool) {
    const fallback = field.id === "enabled" ? "true" : inherited;
    const checked = (value || fallback) === "true";
    return (
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <Switch id={id} aria-label={field.label} aria-invalid={invalid} aria-describedby={`${id}-state`} checked={checked} onCheckedChange={(next) => onChange(String(next))} />
        <span id={`${id}-state`} className="text-sm text-muted-foreground">{value === "" ? unsetBoolLabel(fallback) : checked ? "On" : "Off"}</span>
        {value === "" ? null : <Button type="button" size="xs" variant="ghost" aria-label={`Reset ${field.label} to default`} onClick={() => onChange("")}>Use default</Button>}
      </div>
    );
  }
  return (
    <Input
      id={id}
      aria-label={field.label}
      aria-invalid={invalid}
      value={value}
      disabled={locked}
      placeholder={locked ? "Typed modalities: use the YAML view" : undefined}
      autoComplete="off"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export type RowEditorProps = {
  readonly catalogue: ModelCatalogue;
  readonly editing: Editing;
  readonly saving: boolean;
  readonly failure: string | null;
  readonly onDirty: (dirty: boolean) => void;
  readonly onSave: (ops: CatalogueOp[], notice: string) => void;
  readonly onCancel: () => void;
};

export function RowEditor({ catalogue, editing, saving, failure, onDirty, onSave, onCancel }: RowEditorProps) {
  const { kind } = editing;
  const row = editing.id === null ? null : (rowsOfKind(catalogue, kind).find((one) => one.id === editing.id) ?? null);
  const isNew = row === null;
  const current: Dict | undefined = row === null ? undefined : fieldsOf(row);
  const specs = fieldsOfKind(kind);
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...initialDraft(specs, current), ...Object.fromEntries(Object.entries(editing.preset ?? {}).map(([key, value]) => [key, String(value)])) }));
  const [idText, setIdText] = useState("");
  const [providerId, setProviderId] = useState(String(editing.preset?.["provider"] ?? catalogue.providers[0]?.id ?? ""));
  const [patchText, setPatchText] = useState("");
  const [patchError, setPatchError] = useState<string | null>(null);
  const [view, setView] = useState<DocumentView>(DocumentView.Form);
  const opened = useRef(JSON.stringify(draft));

  const { patch, errors } = buildPatch(specs, current, draft);
  const address = kind === KIND.Link ? `${providerId}:${idText.trim()}` : idText.trim();
  const id = isNew ? address : (row?.id ?? "");
  const shape = kind === KIND.Link ? null : ID_SHAPE[kind];
  const problems = [
    ...Object.values(errors),
    ...(isNew && kind === KIND.Link && (providerId === "" || idText.trim() === "") ? ["Pick the provider and give the id the provider knows the model by."] : []),
    ...(isNew && shape !== null && !shape.pattern.test(id) ? [shape.say] : []),
    ...(isNew && kind !== KIND.Link && rowsOfKind(catalogue, kind).some((one) => one.id === id) ? [`${id} is already in the catalogue.`] : []),
    ...(isNew && kind === KIND.Link && rowsOfKind(catalogue, kind).some((one) => one.id === id) ? [`${id} is already in the catalogue.`] : []),
    ...(isNew ? missing(kind, patch) : []),
  ];
  const changed = Object.keys(patch).length > 0;
  const canSave = problems.length === 0 && changed && !saving;

  const save = (): void => {
    const full: Dict = isNew && kind === KIND.Link ? { ...patch, provider: providerId } : patch;
    const lab = labOf(id);
    const ops: CatalogueOp[] = [
      ...(isNew && kind === KIND.Model && !catalogue.labs.some((one) => one.id === lab) ? [{ kind: KIND.Lab, op: "upsert" as const, id: lab, patch: { name: lab } }] : []),
      ...opsOf(kind, id, full),
    ];
    onSave(ops, `${isNew ? "Added" : "Saved"} ${id}`);
  };

  const applyPatch = (): void => {
    try {
      const parsed: unknown = JSON.parse(patchText);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("a map");
      }
      setPatchError(null);
      onSave(opsOf(kind, id, parsed as Dict), `Saved ${id}`);
    } catch {
      setPatchError("The patch must be a JSON object, such as {\"overrides\": {\"input\": {\"modalities\": [\"text\"]}}}.");
    }
  };

  const dirty = JSON.stringify(draft) !== opened.current || idText !== "" || patchText.trim() !== "";
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const set = (field: FieldSpec, next: string): void => setDraft({ ...draft, [field.id]: next });
  const box = (field: FieldSpec, extraId = "", inherited = "") => (
    <FieldInput field={field} inherited={inherited} id={`${kind}-${field.id}${extraId}`} value={draft[field.id] ?? ""} locked={isLocked(field, getAt(current, field.path))} invalid={errors[field.id] !== undefined} onChange={(next) => set(field, next)} />
  );

  const title = isNew ? `Add ${kind === KIND.Link ? "provider model" : kind}` : `Edit ${row === null ? "" : nameOf(row)}`;
  const modelRow = catalogue.models.find((one) => one.id === draft["model"]);
  const providerRow = catalogue.providers.find((one) => one.id === (isNew ? providerId : providerOfLink(id)));
  const views = kind === KIND.Link ? inheritedView(current, modelRow === undefined ? undefined : fieldsOf(modelRow), providerRow === undefined ? undefined : fieldsOf(providerRow), row?.inherited as Dict | undefined) : [];

  return (
    <form
      aria-label={title}
      data-dialog-form=""
      data-slot="row-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) {
          save();
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {row?.origin === "patched" ? <DialogDescription>A shipped row: only what you change is written to your file.</DialogDescription> : null}
        <DocumentViewSwitch value={view} onChange={setView} disabled={saving} />
      </DialogHeader>
      <DialogBody key={view} className="space-y-4">
        {view === DocumentView.Form ? <>
        <SettingsGroup>
          {isNew ? (
            <div className="flex flex-wrap items-end gap-3 p-3">
              {kind === KIND.Link ? (
                <div className="flex flex-col gap-1 text-sm">
                  <label htmlFor="link-provider">Provider</label>
                  <ChoiceSelect id="link-provider" value={providerId || null} placeholder="Choose a provider" options={catalogue.providers.map((one) => ({ value: one.id, label: one.id }))} onChange={setProviderId} />
                </div>
              ) : null}
              <label className="flex flex-1 flex-col gap-1 text-sm">
                {kind === KIND.Link ? "Id the provider knows it by" : "Id"}
                <Input value={idText} autoComplete="off" onChange={(event) => setIdText(event.target.value)} placeholder={kind === KIND.Model ? "acme/model-1" : kind === KIND.Provider ? "my-provider" : "model-id-at-the-provider"} />
              </label>
            </div>
          ) : null}
          {kind === KIND.Link ? (
            <div className="grid gap-3 p-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-sm">
                Model
                <ChoiceSelect id="link-model" value={draft["model"] ?? ""} onChange={(model) => setDraft({ ...draft, model })} options={[
                  { value: "", label: "None (complete on its own)" },
                  ...(modelRow === undefined && draft["model"] ? [{ value: draft["model"], label: draft["model"] }] : []),
                  ...catalogue.models.map((one) => ({ value: one.id, label: nameOf(one) })),
                ]} className="w-full" />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                Key
                {box(LINK_OWN_FIELDS[1]!)}
              </label>
              <div className="flex flex-col gap-1 text-sm">
                <label htmlFor="link-enabled">Enabled</label>
                {box(LINK_OWN_FIELDS[2]!)}
              </div>
            </div>
          ) : (
            <div className="grid gap-3 p-3 sm:grid-cols-2">
              {specs.map((field) => (
                <div key={field.id} className="flex flex-col gap-1 text-sm">
                  <label htmlFor={`${kind}-${field.id}`}>{field.label}</label>
                  {box(field)}
                  {field.help === undefined ? null : <span className="text-xs text-muted-foreground">{field.help}</span>}
                </div>
              ))}
            </div>
          )}
        </SettingsGroup>

        {kind === KIND.Link ? (
          <SettingsCategory title="What it serves" description="Left: what it inherits from the model and the provider. Right: what this provider model sets itself; leave it empty to inherit.">
            <SettingsGroup>
              <div className="hidden grid-cols-[1fr_1fr_1fr] gap-3 px-3 pt-3 text-xs font-medium text-muted-foreground sm:grid">
                <span>Field</span>
                <span>Inherited</span>
                <span>Own override</span>
              </div>
              {views.map((view) => (
                <div key={view.field.id} className="grid gap-2 p-3 sm:grid-cols-[1fr_1fr_1fr]" data-field={view.field.id} data-overridden={(draft[view.field.id] ?? "") !== ""}>
                  <span className="text-sm">{view.field.label}</span>
                  <span className="text-sm text-muted-foreground" data-slot="inherited">
                    {view.inherited === "" ? "Nothing" : view.inherited}
                    {view.inherited !== "" && view.source !== null ? <span className="block text-xs">from {LAYER_NAME[view.source] ?? view.source}</span> : null}
                  </span>
                  <span className="flex flex-col gap-1">
                    {box(view.field, "", view.inherited)}
                    {errors[view.field.id] === undefined ? null : <span className="text-xs text-destructive">{errors[view.field.id]}</span>}
                    {(draft[view.field.id] ?? "") === "" || view.field.kind === FieldKind.Bool ? null : (
                      <Button type="button" size="sm" variant="ghost" className="self-start" aria-label={`Reset ${view.field.label} to inherited`} onClick={() => set(view.field, "")}>
                        Reset to inherited
                      </Button>
                    )}
                  </span>
                </div>
              ))}
            </SettingsGroup>
          </SettingsCategory>
        ) : null}
        </> : <>
          <YamlPreview label="YAML of the row" text={toPreviewYaml({ ...mergeDicts(current ?? {}, patch), id, ...(isNew && kind === KIND.Link ? { provider: providerId } : {}) })} />
          <p className="text-sm text-muted-foreground">Preview of the form. A null value clears the field when saved.</p>
        </>}

        {problems.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm text-destructive" aria-label="Problems with the form">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        {failure === null ? null : <ProblemAlert message={failure} />}

        {row === null || view !== DocumentView.Yaml ? null : (
          <section aria-label="Catalogue JSON patch" className="rounded-xl border p-3">
            <label className="flex flex-col gap-1 text-sm">
              Patch (JSON; a field set to null is cleared)
              <Textarea value={patchText} rows={4} placeholder={'{"overrides": {"input": {"modalities": ["text"]}}}'} onChange={(event) => setPatchText(event.target.value)} />
            </label>
            {patchError === null ? null : <p className="mt-1 text-sm text-destructive">{patchError}</p>}
            <Button type="button" size="sm" variant="outline" className="mt-2" disabled={patchText.trim() === "" || saving} onClick={applyPatch}>
              Apply patch
            </Button>
          </section>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={!canSave}>
          {saving ? <Spinner className="mr-1 size-3.5" /> : null}
          Save
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </DialogFooter>
    </form>
  );
}
