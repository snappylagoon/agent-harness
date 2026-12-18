import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DefaultMark } from "@/components/ui/default-mark";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { operationLabel, sharedEndpoints } from "../operations/Catalogue";
import type { CatalogueAspect, CatalogueOperation } from "../operations/Catalogue";
import { OperationField, readField, setBudget, setEnabled } from "../operations/Settings";
import type { Dict, OperationScope } from "../operations/Settings";
import { ExecutorChain, NumberBox, PickOne } from "./ExecutorChain";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { OperationPrompts } from "./OperationPrompts";
import { optionFieldsOf, parseOption, pathKey, readOption, setOptionAt } from "./OperationOptions";
import type { OptionField } from "./OperationOptions";
import { OperationRunsPanel } from "./OperationRunsPanel";

// One card of the Operations view: an aspect of the session's own work (title, summaries, memory, decisions, permission, catalogue), made from the host's
// catalogue, so a new aspect is data and needs no code here. A card holds the aspect's settings (enabled, the executor chain, the budget, the typed options),
// the prompts of its operations, one section per operation to override any of them, and the way to its run history. Every edit is an edit of the `operations`
// value of the draft; a field the layer leaves out shows what applies below it.

type Edit = { readonly value: Dict | undefined; readonly onChange: (next: Dict) => void };

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

function OptionRow({ field, scope, value, onChange, defaults }: Edit & { field: OptionField; scope: OperationScope; defaults: Dict }) {
  const stored = readOption(value, scope, field.path);
  const fallback = field.path.reduce<unknown>((at, name) => (isDict(at) ? at[name] : undefined), defaults) ?? field.fallback;
  const name = pathKey(field.path);
  const label = `${field.label}${field.path.length > 1 ? ` (${field.path[0]})` : ""}`;
  const set = (next: unknown): void => onChange(setOptionAt(value, scope, field.path, next));
  const shown = stored ?? fallback;
  const hint = fallback === undefined ? undefined : Array.isArray(fallback) ? fallback.join(", ") : String(fallback);
  // the value in the box is the default one when nothing is stored, or what is stored says the same
  const isDefault = fallback !== undefined && (stored === undefined || JSON.stringify(stored) === JSON.stringify(fallback));
  return (
    <SettingsRow label={label} description={field.description} {...(stored === undefined ? {} : { source: <Button type="button" variant="link" size="xs" className="h-auto w-fit p-0" onClick={() => set(undefined)}>Use the default</Button> })}>
      {field.kind === "boolean" ? <Switch aria-label={label} data-option={name} checked={shown === true} onCheckedChange={(checked) => set(checked)} /> : null}
      {field.kind === "enum" ? (
        <PickOne label={label} value={String(shown ?? field.choices[0] ?? "")} choices={field.choices.map((choice) => ({ value: choice, label: choice }))} onChange={(choice) => set(choice)} />
      ) : null}
      {field.kind === "number" ? (
        <NumberBox label={label} value={typeof stored === "number" ? stored : undefined} integer={field.integer} min={field.min} max={field.max} {...(hint === undefined ? {} : { placeholder: hint })} onChange={set} />
      ) : null}
      {field.kind === "text" ? <Input aria-label={label} className="w-64 max-w-full" placeholder={hint ?? ""} value={typeof stored === "string" ? stored : ""} onChange={(event) => set(parseOption(field, event.target.value))} /> : null}
      {field.kind === "list" ? (
        <Textarea aria-label={label} className="w-64 max-w-full font-mono text-xs" rows={3} placeholder={hint ?? "One per line"} value={Array.isArray(stored) ? stored.join("\n") : ""} onChange={(event) => set(parseOption(field, event.target.value))} />
      ) : null}
      {isDefault ? <DefaultMark /> : null}
    </SettingsRow>
  );
}

type FieldsProps = Edit & {
  scope: OperationScope;
  /** The endpoint kinds the scope allows, and those the engine can run now. */
  allowed: readonly string[];
  implemented: readonly string[];
  defaults: readonly { readonly endpoint: string; readonly model?: string }[];
  optionsSchema: Dict;
  optionDefaults: Dict;
  enabledByDefault: boolean;
  /** The label to use in names, so two scopes of one card do not share them. */
  prefix: string;
};

/** The settings every scope has: enabled, the chain, the budget and the typed options. */
function ScopeFields({ scope, value, onChange, allowed, implemented, defaults, optionsSchema, optionDefaults, enabledByDefault, prefix }: FieldsProps) {
  const enabled = readField(value, scope, OperationField.Enabled);
  const budget = readField(value, scope, OperationField.Budget);
  const tokens = isDict(budget) && typeof budget["max_tokens"] === "number" ? budget["max_tokens"] : undefined;
  const fields = optionFieldsOf(optionsSchema);
  return (
    <SettingsGroup label={`${prefix} settings`}>
      <SettingsRow
        label="Enabled"
        description={`On by default: ${enabledByDefault ? "yes" : "no"}.`}
        {...(enabled === undefined ? {} : { source: <Button type="button" variant="link" size="xs" className="h-auto w-fit p-0" onClick={() => onChange(setEnabled(value, scope, undefined))}>Use the default</Button> })}
      >
        <Switch aria-label={`${prefix} enabled`} checked={typeof enabled === "boolean" ? enabled : enabledByDefault} onCheckedChange={(checked) => onChange(setEnabled(value, scope, checked))} />
        {enabled === undefined || enabled === enabledByDefault ? <DefaultMark /> : null}
      </SettingsRow>
      <SettingsRow label="Executors" description="Tried in order: the next runs when one fails or is not confident enough." below={<ExecutorChain scope={scope} value={value} onChange={onChange} allowed={allowed} implemented={implemented} defaults={defaults} />} />
      <SettingsRow label="Budget" description="The most tokens one run may spend. Blank leaves it to the session's side-call limit.">
        <NumberBox label={`${prefix} token budget`} value={tokens} integer min={1} onChange={(next) => onChange(setBudget(value, scope, next))} />
        <span className="text-xs text-muted-foreground">tokens</span>
      </SettingsRow>
      {fields.map((field) => (
        <OptionRow key={pathKey(field.path)} field={field} scope={scope} value={value} onChange={onChange} defaults={optionDefaults} />
      ))}
    </SettingsGroup>
  );
}

function OperationOverride({ aspect, operation, value, onChange }: Edit & { aspect: CatalogueAspect; operation: CatalogueOperation }) {
  const scope = { aspect: aspect.id, operation: operation.operation };
  const label = operationLabel(operation);
  const set = isDict(readOverride(value, aspect.id, operation.operation));
  return (
    <details className="rounded-xl border bg-card p-3" data-slot="operation-override" data-operation={operation.id} {...(set ? { open: true } : {})}>
      <summary className="cursor-pointer text-sm font-medium">Override for {label}</summary>
      <div className="mt-3">
        <ScopeFields
          scope={scope}
          value={value}
          onChange={onChange}
          allowed={operation.endpoints}
          implemented={operation.implementedEndpoints}
          defaults={operation.defaultExecutors}
          optionsSchema={operation.inheritsAspectOptions ? {} : (operation.optionsSchema as Dict)}
          optionDefaults={operation.optionDefaults as Dict}
          enabledByDefault={operation.enabledByDefault}
          prefix={label}
        />
      </div>
    </details>
  );
}

const readOverride = (value: Dict | undefined, aspect: string, operation: string): unknown => {
  const group = value?.[aspect];
  const overrides = isDict(group) ? group["operations"] : undefined;
  return isDict(overrides) ? overrides[operation] : undefined;
};

export function OperationCard({ aspect, value, onChange }: { aspect: CatalogueAspect } & Edit) {
  const [runs, setRuns] = useState(false);
  const scope = { aspect: aspect.id };
  const shared = sharedEndpoints(aspect);
  const first = aspect.operations[0];
  const implemented = shared.filter((kind) => aspect.operations.every((one) => one.implementedEndpoints.includes(kind)));
  const optionDefaults = (aspect.operations.find((one) => one.inheritsAspectOptions)?.optionDefaults ?? {}) as Dict;
  return (
    <SettingsCategory title={aspect.title} description={aspect.description}>
      <div data-slot="operation-card" data-aspect={aspect.id} className="flex flex-col gap-3">
        <ScopeFields
          scope={scope}
          value={value}
          onChange={onChange}
          allowed={shared}
          implemented={implemented}
          defaults={first?.defaultExecutors ?? []}
          optionsSchema={aspect.optionsSchema as Dict}
          optionDefaults={optionDefaults}
          enabledByDefault={aspect.operations.some((one) => one.enabledByDefault)}
          prefix={aspect.title}
        />
        <OperationPrompts aspect={aspect} value={value} onChange={onChange} />
        {aspect.operations.length > 1 ? aspect.operations.map((operation) => <OperationOverride key={operation.id} aspect={aspect} operation={operation} value={value} onChange={onChange} />) : null}
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => setRuns(true)}>
            Run history
          </Button>
        </div>
        {runs ? <OperationRunsPanel aspect={aspect} open onClose={() => setRuns(false)} /> : null}
      </div>
    </SettingsCategory>
  );
}
