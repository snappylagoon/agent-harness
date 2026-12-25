import type { ComponentProps, ReactNode } from "react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";

type Choice<T extends string> = { readonly value: T; readonly label: string; readonly disabled?: boolean; readonly mark?: ReactNode };

type ChoiceSelectProps<T extends string> = Omit<ComponentProps<typeof SelectTrigger>, "children" | "value" | "onChange"> & {
  readonly value: T | null;
  readonly options: readonly Choice<T>[];
  readonly onChange: (value: T) => void;
  readonly placeholder?: string;
};

export function ChoiceSelect<T extends string>({ value, options, onChange, placeholder, disabled, ...trigger }: ChoiceSelectProps<T>) {
  return (
    <Select value={value} items={[...options]} disabled={disabled ?? false} onValueChange={(next) => {
      if (next !== null) onChange(next);
    }}>
      <SelectTrigger {...trigger}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} label={option.label} disabled={option.disabled ?? false} textClassName="min-w-0 shrink whitespace-normal [overflow-wrap:anywhere]">
            {option.label}
            {option.mark}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
