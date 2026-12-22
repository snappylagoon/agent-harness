import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { DefaultMark } from "@/components/ui/default-mark";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";

import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { GENERATION_FIELDS, GenerationKnob, KnobShape, budgetProblem, generationPath, knobText, knobValueOf, parseKnob, sameKnob } from "./Generation";
import type { GenerationField, KnobValue } from "./Generation";
import { setIn } from "./TypeSettings";
import type { Dict } from "./TypeSettings";


const BUDGET_CHECK = "generation.reasoningBudget";

type RowProps = {
  readonly field: GenerationField;
  /** What this layer sets itself. */
  readonly own: unknown;
  /** What the layer above (or the model) gives, shown while this one sets nothing. */
  readonly inherited: string;
  readonly source: ReactNode;
  readonly extraError: string | null;
  readonly onChange: (value: KnobValue | undefined) => void;
  readonly onError: (error: string | null) => void;
};

function KnobRow({ field, own, inherited, source, extraError, onChange, onError }: RowProps) {
  const [text, setText] = useState(knobText(own));
  const parsed = parseKnob(field, text);
  const lines = field.shape === KnobShape.Lines;
  const id = `generation-${field.knob}`;
  useEffect(() => {
    const typed = parseKnob(field, text);
    if (!typed.ok || !sameKnob(typed.value, own)) {
      setText(knobText(own));
      onError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(own)]);
  const problem = parsed.ok ? extraError : parsed.error;
  const placeholder = inherited === "" ? field.placeholder : inherited.replace(/\n/g, ", ");
  const change = (next: string): void => {
    setText(next);
    const read = parseKnob(field, next);
    onError(read.ok ? null : read.error);
    if (read.ok) {
      onChange(read.value);
    }
  };
  return (
    <SettingsRow label={field.label} htmlFor={id} description={problem === null ? field.help : undefined} source={source} invalid={problem !== null} below={problem === null ? undefined : <FieldError>{problem}</FieldError>}>
      {field.shape === KnobShape.Flag ? (
        <Switch id={id} aria-label={field.label} checked={own === true} onCheckedChange={(checked) => onChange(checked ? true : undefined)} />
      ) : lines ? (
        <Textarea id={id} aria-label={field.label} aria-invalid={problem !== null} className="min-h-16 w-64 max-w-full font-mono text-xs" rows={2} placeholder={placeholder} value={text} onChange={(event) => change(event.target.value)} />
      ) : (
        <Input id={id} inputMode="decimal" className="w-32" aria-label={field.label} aria-invalid={problem !== null} placeholder={placeholder} value={text} onChange={(event) => change(event.target.value)} />
      )}
      {text === "" && field.shape !== KnobShape.Flag ? <DefaultMark /> : null}
    </SettingsRow>
  );
}

/** The call settings of the layer: blank means the layer above (or the model's own default) applies. Shared by the type settings and the session settings. */
export function GenerationSection({ draft, view, inherited, edit, report, source }: { draft: Dict; view: Dict; inherited: Dict; edit: (next: Dict) => void; report: (name: string) => (error: string | null) => void; source: (path: string) => ReactNode }) {
  const budget = budgetProblem(view);
  useEffect(() => {
    report(BUDGET_CHECK)(budget);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [budget]);
  return (
    <SettingsCategory title="Generation" description="How the model writes its replies. A box left blank follows the layer above, then the model's own default. A single message can still override it.">
      <SettingsGroup>
        {GENERATION_FIELDS.map((field) => (
          <KnobRow
            key={field.knob}
            field={field}
            own={knobValueOf(draft, field.knob)}
            inherited={knobText(knobValueOf(inherited, field.knob))}
            source={source(generationPath(field.knob))}
            extraError={field.knob === GenerationKnob.ReasoningBudget ? budget : null}
            onChange={(value) => edit(setIn(draft, generationPath(field.knob), value))}
            onError={report(field.knob)}
          />
        ))}
      </SettingsGroup>
    </SettingsCategory>
  );
}
