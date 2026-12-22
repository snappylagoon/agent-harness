import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, BracesIcon, DicesIcon, EyeIcon, GaugeIcon, MessageSquareIcon, MessageSquareTextIcon, PlusIcon, ScanTextIcon, ServerIcon, SlidersHorizontalIcon, Trash2Icon, ArrowDownUpIcon, BoxesIcon, ZapIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

import { AiLabelled } from "../models/AiIcon";
import type { AiIconQuery } from "../models/AiIcons";
import { ModelPicker } from "../models/ModelPicker";
import { useOfferings } from "../models/Offerings";
import { Tip } from "../sidebar/Tip";
import { entryOf } from "../chat/Models";
import type { OfferingLike } from "../chat/Models";
import { ENDPOINT_KINDS } from "../../../../../packages/core/src/operations/Names";
import {
  DECISION_JSON_MODES,
  DECISION_PRESET_LABEL,
  addExecutor,
  applyDecisionPreset,
  decisionOfferings,
  moveExecutor,
  patchExecutor,
  patchExecutorRequest,
  readExecutors,
  removeExecutor,
} from "../operations/Settings";
import type { DecisionOffering, Dict, Executor, OperationScope } from "../operations/Settings";


export const INHERIT = "inherit";
const PROVIDER_ORDER = "order";
/** The request settings of a chat executor: `AiTextGenerationSettingsObject` spells them in camelCase and refuses any other key; the other endpoints take none of these. */
export const REQUEST_FIELDS = [
  { key: "maxOutputTokens", label: "Max reply", hint: "The most tokens one reply may have.", integer: true, min: 1, max: undefined, icon: MessageSquareTextIcon },
  { key: "temperature", label: "Randomness", hint: "Low is steady. High is varied. 0 to 1.", integer: false, min: 0, max: 1, icon: DicesIcon },
] as const;

/** How each endpoint reads in the list: a plain word and an icon. */
const ENDPOINT_FACE: Readonly<Record<string, { readonly label: string; readonly icon: LucideIcon }>> = {
  chat: { label: "Chat", icon: MessageSquareIcon },
  decision: { label: "Quick answer", icon: ZapIcon },
  extraction: { label: "Extract", icon: ScanTextIcon },
  rerank: { label: "Rerank", icon: ArrowDownUpIcon },
  embedding: { label: "Embed", icon: BoxesIcon },
};
const faceOf = (kind: string): { readonly label: string; readonly icon: LucideIcon } => ENDPOINT_FACE[kind] ?? { label: kind, icon: MessageSquareIcon };

export type Choice = { readonly value: string; readonly label: string; readonly disabled?: boolean; readonly icon?: AiIconQuery; readonly glyph?: LucideIcon };

const ChoiceFace = ({ choice }: { choice: Choice }) => {
  if (choice.glyph !== undefined) {
    const Glyph = choice.glyph;
    return <span className="flex items-center gap-2"><Glyph aria-hidden className="size-4 text-muted-foreground" />{choice.label}</span>;
  }
  return choice.icon === undefined ? <>{choice.label}</> : <AiLabelled name={choice.label} {...choice.icon}>{choice.label}</AiLabelled>;
};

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

type NumberBoxProps = { label: string; value: number | undefined; onChange: (value: number | undefined) => void; integer?: boolean; min?: number; max?: number; placeholder?: string };

const acceptable = (next: number, { integer, min, max }: Pick<NumberBoxProps, "integer" | "min" | "max">): boolean =>
  Number.isFinite(next) && (integer !== true || Number.isInteger(next)) && (min === undefined || next >= min) && (max === undefined || next <= max);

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

/** The models that can answer a decision, as entries for the shared model picker. */
function useDecisionEntries() {
  const offerings = useOfferings();
  return useMemo(() => decisionOfferings((offerings.data ?? []) as unknown as readonly (DecisionOffering & OfferingLike)[]).map(entryOf), [offerings.data]);
}

function Knob({ icon: Icon, label, hint, children }: { icon: LucideIcon; label: string; hint: string; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <Tip label={hint}>
        <span className="inline-flex items-center gap-1.5">
          <Icon aria-hidden className="size-3.5" />
          {label}
        </span>
      </Tip>
      {children}
    </label>
  );
}

type RowProps = { index: number; count: number; executor: Executor; scope: OperationScope; value: Dict | undefined; onChange: (next: Dict) => void; allowed: readonly string[]; implemented: readonly string[] };

function ExecutorRow({ index, count, executor, scope, value, onChange, allowed, implemented }: RowProps) {
  const name = `Model ${index + 1}`;
  const decisionEntries = useDecisionEntries();
  const isDecision = executor.endpoint === ENDPOINT_KINDS.Decision;
  const isChat = executor.endpoint === ENDPOINT_KINDS.Chat;
  const patch = (fields: Partial<Record<keyof Executor, unknown>>): void => onChange(patchExecutor(value, scope, index, fields));
  const endpoints = allowed.map((kind) => ({ value: kind, label: implemented.includes(kind) ? faceOf(kind).label : `${faceOf(kind).label} (soon)`, glyph: faceOf(kind).icon, disabled: !implemented.includes(kind) && kind !== executor.endpoint }));
  const order = isDict(executor.provider) && Array.isArray(executor.provider[PROVIDER_ORDER]) ? (executor.provider[PROVIDER_ORDER] as string[]).join(", ") : "";
  const request = executor.request ?? {};
  const tuned = order !== "" || Object.keys(request).length > 0 || executor.min_confidence !== undefined || executor.shadow === true;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3" data-slot="executor" data-endpoint={executor.endpoint}>
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">{index + 1}</span>
        <PickOne label={`${name} type`} value={executor.endpoint} choices={endpoints} onChange={(endpoint) => patch({ endpoint })} />
        <div className="min-w-48 flex-1">
          {isDecision ? (
            <ModelPicker variant="popover" entries={decisionEntries} ariaLabel={`${name} model`} value={executor.model ?? ""} emptyLabel="Pick a model" onChange={(model) => patch({ model })} />
          ) : (
            <ModelPicker variant="popover" ariaLabel={`${name} model`} value={executor.model === INHERIT ? "" : (executor.model ?? "")} emptyLabel="The session's model" onChange={(model) => patch({ model: model === "" ? undefined : model })} />
          )}
        </div>
        <span className="flex items-center gap-1">
          <Tip label="Move up"><Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => onChange(moveExecutor(value, scope, index, index - 1))}><ArrowUpIcon /></Button></Tip>
          <Tip label="Move down"><Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${name} down`} disabled={index === count - 1} onClick={() => onChange(moveExecutor(value, scope, index, index + 1))}><ArrowDownIcon /></Button></Tip>
          <Tip label="Remove"><Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${name}`} onClick={() => onChange(removeExecutor(value, scope, index))}><Trash2Icon /></Button></Tip>
        </span>
      </div>
      <Disclosure title="Tuning" icon={SlidersHorizontalIcon} hint={tuned ? "Custom" : undefined} defaultOpen={tuned}>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Knob icon={ServerIcon} label="Providers" hint="Providers to try first, comma apart.">
            <Input
              className="w-40"
              aria-label={`${name} provider order`}
              placeholder="Any"
              value={order}
              onChange={(event) => {
                const list = event.target.value.split(",").map((one) => one.trim()).filter((one) => one !== "");
                patch({ provider: list.length === 0 ? undefined : { ...(isDict(executor.provider) ? executor.provider : {}), [PROVIDER_ORDER]: list } });
              }}
            />
          </Knob>
          {(isChat ? REQUEST_FIELDS : []).map((field) => (
            <Knob key={field.key} icon={field.icon} label={field.label} hint={field.hint}>
              <NumberBox
                label={`${name} ${field.label.toLowerCase()}`}
                value={typeof request[field.key] === "number" ? (request[field.key] as number) : undefined}
                integer={field.integer}
                min={field.min}
                {...(field.max === undefined ? {} : { max: field.max })}
                onChange={(next) => {
                  const { [field.key]: _gone, ...rest } = request;
                  void _gone;
                  patch({ request: next === undefined ? rest : { ...rest, [field.key]: next } });
                }}
              />
            </Knob>
          ))}
          <Knob icon={GaugeIcon} label="Sure enough" hint="Below this, the next model runs. 0 to 1.">
            <NumberBox label={`${name} confidence threshold`} value={executor.min_confidence} min={0} max={1} placeholder="0 to 1" onChange={(next) => patch({ min_confidence: next })} />
          </Knob>
          {isDecision ? (
            <Knob icon={BracesIcon} label="JSON" hint="How the answer is asked for.">
              <PickOne
                label={`${name} json mode`}
                value={typeof request["json_mode"] === "string" ? request["json_mode"] : "auto"}
                choices={DECISION_JSON_MODES.map((mode) => ({ value: mode, label: mode }))}
                onChange={(mode) => onChange(patchExecutorRequest(value, scope, index, "json_mode", mode === "auto" ? undefined : mode))}
              />
            </Knob>
          ) : null}
          <Knob icon={EyeIcon} label="Test only" hint="Runs and is saved, but never decides.">
            <Switch aria-label={`${name} shadow`} checked={executor.shadow === true} onCheckedChange={(checked) => patch({ shadow: checked ? true : undefined })} />
          </Knob>
        </div>
      </Disclosure>
    </li>
  );
}

type ChainProps = {
  scope: OperationScope;
  value: Dict | undefined;
  onChange: (next: Dict) => void;
  allowed: readonly string[];
  implemented: readonly string[];
  defaults: readonly { readonly endpoint: string; readonly model?: string }[];
};

export function ExecutorChain({ scope, value, onChange, allowed, implemented, defaults }: ChainProps) {
  const chain = readExecutors(value, scope);
  const offersPreset = allowed.includes(ENDPOINT_KINDS.Decision) && implemented.includes(ENDPOINT_KINDS.Decision);
  const decisionEntries = useDecisionEntries();
  const starter = allowed.find((kind) => implemented.includes(kind)) ?? allowed[0];
  return (
    <div className="flex flex-col gap-2" data-slot="executor-chain">
      {chain.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Default: {defaults.length === 0 ? "none" : defaults.map((one) => `${faceOf(one.endpoint).label} (${one.model === undefined || one.model === INHERIT ? "the session's model" : one.model})`).join(" → ")}
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {chain.map((executor, index) => (
            <ExecutorRow key={index} index={index} count={chain.length} executor={executor} scope={scope} value={value} onChange={onChange} allowed={allowed} implemented={implemented} />
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={starter === undefined} onClick={() => onChange(addExecutor(value, scope, { endpoint: starter! }))}>
          <PlusIcon /> Add model
        </Button>
        {offersPreset ? (
          <div className="w-64 max-w-full">
            <ModelPicker variant="popover" entries={decisionEntries} ariaLabel={DECISION_PRESET_LABEL} value="" emptyLabel={DECISION_PRESET_LABEL} onChange={(model) => { if (model !== "") onChange(applyDecisionPreset(value, scope, model)); }} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
