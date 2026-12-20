import { CheckIcon, ChevronDownIcon, SparklesIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FadeText } from "@/components/ui/fade-text";
import { usePersonalities } from "./Personalities";

export function PersonalityPicker({ value, inherit = false, inheritedLabel = "Agent personality", disabled, id, onChange }: {
  readonly value: string | null | undefined;
  readonly inherit?: boolean;
  readonly inheritedLabel?: string;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly onChange: (choice: string | null | undefined) => void;
}) {
  const prompts = usePersonalities();
  const items = prompts.data ?? [];
  const name = items.find((item) => item.id === value)?.data.name;
  const title = value === undefined && inherit ? inheritedLabel : value == null ? "No personality"
    : name ?? (prompts.isSuccess ? `Unavailable: ${value}` : value);

  const item = (label: string, choice: string | null | undefined) =>
    <DropdownMenuItem key={choice ?? label} onClick={() => onChange(choice)}>
      {value === choice ? <CheckIcon aria-hidden /> : null}{label}
    </DropdownMenuItem>;

  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button type="button" id={id} aria-label="Personality" variant="outline"
      disabled={disabled} className="w-full min-w-0 justify-between" />}>
      <SparklesIcon aria-hidden className="text-muted-foreground" />
      <FadeText className="flex-1 text-left">{title}</FadeText>
      <ChevronDownIcon aria-hidden />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="max-h-72 min-w-(--anchor-width) overflow-y-auto">
      {inherit ? item(inheritedLabel, undefined) : null}
      {item("No personality", null)}
      {items.map(({ id: promptId, data }) => item(data.name, promptId))}
      {prompts.isError ? <DropdownMenuItem disabled>Personalities could not be loaded</DropdownMenuItem> : null}
    </DropdownMenuContent>
  </DropdownMenu>;
}
