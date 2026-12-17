import { useMemo, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

import { AiLabelled } from "../models/AiIcon";
import { AiIconScope } from "../models/AiIcons";
import type { AiIconQuery } from "../models/AiIcons";
import { ModelPicker } from "../models/ModelPicker";
import { useOfferings } from "../models/Offerings";
import { ENDPOINT_KINDS } from "../../../../../packages/core/src/operations/Names";
import {
  DECISION_JSON_MODES,
  DECISION_NONE_NOTE,
  DECISION_PRESET_LABEL,
  addExecutor,
  applyDecisionPreset,
  decisionChoices,
  decisionPriceLabel,
  hiddenDecisionCount,
  moveExecutor,
  patchExecutor,
  patchExecutorRequest,
  readExecutors,
  removeExecutor,
} from "../operations/Settings";
import type { DecisionOffering, Dict, Executor, OperationScope } from "../operations/Settings";

// The executor chain of one scope (an aspect or one operation): the executors tried in order, each an endpoint (only the kinds the scope allows; one the engine
// cannot run yet is marked), a model (or the session's own), a provider preference, the request settings, a confidence threshold and a shadow switch. The chain
// is edited over the `operations` value of the draft (`../operations/Settings`).

export const INHERIT = "inherit";
const PROVIDER_ORDER = "order";
const REQUEST_FIELDS = [
  { key: "max_output_tokens", label: "Max output tokens", integer: true },
  { key: "temperature", label: "Temperature", integer: false },
] as const;

/** A choice of a select; `icon` (a model's address) puts its maker's mark in front of the label, in the list and in the closed trigger. */
export type Choice = { readonly value: string; readonly label: string; readonly disabled?: boolean; readonly icon?: AiIconQuery };

const ChoiceFace = ({ choice }: { choice: Choice }) => (choice.icon === undefined ? <>{choice.label}</> : <AiLabelled name={choice.label} {...choice.icon}>{choice.label}</AiLabelled>);

export function PickOne({ label, value, choices, onChange }: { label: string; value: string; choices: readonly Choice[]; onChange: (value: string) => void }) {
  return (
    <Select items={Object.fromEntries(choices.map((choice) => [choice.value, choice.label]))} value={value} onValueChange={(next) => onChange(next as string)}>
      <SelectTrigger aria-label={label} className="w-56 max-w-full">
        <SelectValue>{(shown: string) => { const choice = choices.find((one) => one.value === shown); return choice === undefined ? shown : <ChoiceFace choice={choice} />; }}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value} disabled={choice.disabled === true}><ChoiceFace choice={choice} /></SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const modelIcon = (address: string): AiIconQuery => ({ modelId: address, scope: AiIconScope.Lab });

/** The models that can answer a decision, cheapest first, as `<name> [badge] <price>`; the current one stays visible when it is not listed. `hidden` counts the offerings left out. */
export function useDecisionChoices(current: string | undefined): { readonly choices: readonly Choice[]; readonly hidden: number } {
  const offerings = useOfferings();
  return useMemo(() => {
    const items = (offerings.data ?? []) as unknown as readonly DecisionOffering[];
    const listed = decisionChoices(items);
    const unknown = current !== undefined && current !== INHERIT && current !== "" && !listed.some((one) => one.address === current);
    return {
      choices: [...(unknown ? [{ value: current, label: current, icon: modelIcon(current) }] : []), ...listed.map((one) => ({ value: one.address, icon: modelIcon(one.address), label: `${one.label} [${one.badge}] ${decisionPriceLabel(one)}` }))],
      hidden: hiddenDecisionCount(items),
    };
  }, [offerings.data, current]);
}

type NumberBoxProps = { label: string; value: number | undefined; onChange: (value: number | undefined) => void; integer?: boolean; min?: number; max?: number; placeholder?: string };

const acceptable = (next: number, { integer, min, max }: Pick<NumberBoxProps, "integer" | "min" | "max">): boolean =>
  Number.isFinite(next) && (integer !== true || Number.isInteger(next)) && (min === undefined || next >= min) && (max === undefined || next <= max);

/** A number box that keeps what is typed until it is a number in range (or blank, which removes the value). */
export function NumberBox({ label, value, onChange, integer, min, max, placeholder }: NumberBoxProps) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const range = { integer, min, max };
  const bad = text.trim() !== "" && !acceptable(Number(text), range);
  return (
    <Input
      inputMode="decimal"
      className="w-32"
      aria-label={label}
      aria-invalid={bad}
      {...(placeholder === undefined ? {} : { placeholder })}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        if (event.target.value.trim() === "") {
          onChange(undefined);
        } else if (acceptable(Number(event.target.value), range)) {
          onChange(Number(event.target.value));
        }
      }}
    />
  );
}

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

type RowProps = { index: number; count: number; executor: Executor; scope: OperationScope; value: Dict | undefined; onChange: (next: Dict) => void; allowed: readonly string[]; implemented: readonly string[] };

function ExecutorRow({ index, count, executor, scope, value, onChange, allowed, implemented }: RowProps) {
  const name = `Executor ${index + 1}`;
  const decision = useDecisionChoices(executor.model);
  const isDecision = executor.endpoint === ENDPOINT_KINDS.Decision;
  const patch = (fields: Partial<Record<keyof Executor, unknown>>): void => onChange(patchExecutor(value, scope, index, fields));
  const endpoints = allowed.map((kind) => ({ value: kind, label: implemented.includes(kind) ? kind : `${kind} (not implemented yet)`, disabled: !implemented.includes(kind) && kind !== executor.endpoint }));
  const order = isDict(executor.provider) && Array.isArray(executor.provider[PROVIDER_ORDER]) ? (executor.provider[PROVIDER_ORDER] as string[]).join(", ") : "";
  const request = executor.request ?? {};
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3" data-slot="executor" data-endpoint={executor.endpoint}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{name}</span>
        <PickOne label={`${name} endpoint`} value={executor.endpoint} choices={endpoints} onChange={(endpoint) => patch({ endpoint })} />
        {isDecision ? (
          <div className="flex flex-col gap-1">
            <PickOne label={`${name} model`} value={executor.model ?? ""} choices={decision.choices} onChange={(model) => patch({ model })} />
            <p className="text-xs text-muted-foreground">{DECISION_NONE_NOTE} ({decision.hidden} hidden)</p>
          </div>
        ) : (
          <ModelPicker ariaLabel={`${name} model`} value={executor.model === INHERIT ? "" : (executor.model ?? "")} emptyLabel="The session's model" onChange={(model) => patch({ model: model === "" ? undefined : model })} />
        )}
        <span className="ml-auto flex items-center gap-1">
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => onChange(moveExecutor(value, scope, index, index - 1))}>
            <ArrowUpIcon />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${name} down`} disabled={index === count - 1} onClick={() => onChange(moveExecutor(value, scope, index, index + 1))}>
            <ArrowDownIcon />
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${name}`} onClick={() => onChange(removeExecutor(value, scope, index))}>
            <Trash2Icon />
          </Button>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <label className="flex items-center gap-2">
          Provider order
          <Input
            className="w-48"
            aria-label={`${name} provider order`}
            placeholder="any provider"
            value={order}
            onChange={(event) => {
              const list = event.target.value.split(",").map((one) => one.trim()).filter((one) => one !== "");
              patch({ provider: list.length === 0 ? undefined : { ...(isDict(executor.provider) ? executor.provider : {}), [PROVIDER_ORDER]: list } });
            }}
          />
        </label>
        {REQUEST_FIELDS.map((field) => (
          <label key={field.key} className="flex items-center gap-2">
            {field.label}
            <NumberBox
              label={`${name} ${field.label.toLowerCase()}`}
              value={typeof request[field.key] === "number" ? (request[field.key] as number) : undefined}
              integer={field.integer}
              min={0}
              onChange={(next) => {
                const { [field.key]: _gone, ...rest } = request;
                void _gone;
                patch({ request: next === undefined ? rest : { ...rest, [field.key]: next } });
              }}
            />
          </label>
        ))}
        <label className="flex items-center gap-2">
          Confidence threshold
          <NumberBox label={`${name} confidence threshold`} value={executor.min_confidence} min={0} max={1} placeholder="0 to 1" onChange={(next) => patch({ min_confidence: next })} />
        </label>
        {isDecision ? (
          <label className="flex items-center gap-2">
            JSON mode
            <PickOne
              label={`${name} json mode`}
              value={typeof request["json_mode"] === "string" ? request["json_mode"] : "auto"}
              choices={DECISION_JSON_MODES.map((mode) => ({ value: mode, label: mode }))}
              onChange={(mode) => onChange(patchExecutorRequest(value, scope, index, "json_mode", mode === "auto" ? undefined : mode))}
            />
          </label>
        ) : null}
        <label className="flex items-center gap-2" title="A shadow run is recorded but never decides; the next executor decides. Recommended as the first state.">
          Shadow (recorded, never decides)
          <Switch aria-label={`${name} shadow`} checked={executor.shadow === true} onCheckedChange={(checked) => patch({ shadow: checked ? true : undefined })} />
        </label>
      </div>
    </li>
  );
}

type ChainProps = {
  scope: OperationScope;
  value: Dict | undefined;
  onChange: (next: Dict) => void;
  allowed: readonly string[];
  implemented: readonly string[];
  /** What runs while the layer sets no chain: shown as a line, never edited in place. */
  defaults: readonly { readonly endpoint: string; readonly model?: string }[];
};

export function ExecutorChain({ scope, value, onChange, allowed, implemented, defaults }: ChainProps) {
  const chain = readExecutors(value, scope);
  const offersPreset = allowed.includes(ENDPOINT_KINDS.Decision) && implemented.includes(ENDPOINT_KINDS.Decision);
  const [presetModel, setPresetModel] = useState("");
  const decision = useDecisionChoices(undefined);
  const starter = allowed.find((kind) => implemented.includes(kind)) ?? allowed[0];
  return (
    <div className="flex flex-col gap-2" data-slot="executor-chain">
      {chain.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Default chain: {defaults.length === 0 ? "none" : defaults.map((one) => `${one.endpoint} on ${one.model === undefined || one.model === INHERIT ? "the session's model" : one.model}`).join(", then ")}.
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {chain.map((executor, index) => (
            <ExecutorRow key={index} index={index} count={chain.length} executor={executor} scope={scope} value={value} onChange={onChange} allowed={allowed} implemented={implemented} />
          ))}
        </ol>
      )}
      {offersPreset ? (
        <div className="flex flex-wrap items-center gap-2">
          <PickOne label="Preset decision model" value={presetModel} choices={decision.choices} onChange={setPresetModel} />
          <Button type="button" size="sm" variant="outline" disabled={presetModel === ""} onClick={() => onChange(applyDecisionPreset(value, scope, presetModel))}>
            {DECISION_PRESET_LABEL}
          </Button>
        </div>
      ) : null}
      <div>
        <Button type="button" size="sm" variant="outline" disabled={starter === undefined} onClick={() => onChange(addExecutor(value, scope, { endpoint: starter! }))}>
          Add executor
        </Button>
      </div>
    </div>
  );
}
