import { cn } from "cn";
import type { LucideIcon } from "lucide-react";
import { CheckIcon, ChevronDownIcon, SearchIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { KeyboardEvent, ReactElement, RefObject } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { InlinePanel } from "../../features/models/ModelPicker";
import { KINDS } from "../../features/pickers/Kinds";
import type { PickerItem, PickerKind } from "../../features/pickers/Kinds";
import { dropLast, toggleValue, unknownOf, visibleRows } from "../../features/pickers/Select";

// The entity picker: one list for every kind of thing a form names (sessions, agents, prompts, skills, MCP servers, tools, session types), with the
// rows of the kind (features/pickers/Kinds.ts). Single mode: a pick closes. Multiple mode: a pick toggles a check mark, the list stays open and the value
// shows as chips. The search is client-side over the row's `searchText`; at most 100 rows are drawn, with a hint to type to search for the rest.
// Like the model field, the list is drawn INLINE in the flow of a form (`variant="field"`, the default: inside a Dialog a floating popover cannot be
// tested and fights the focus trap); `variant="popover"` is for a page.

type Common = {
  readonly kind: PickerKind;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  /** The element that opens the list (popover variant only; it replaces the default button). */
  readonly trigger?: ReactElement;
  /** Names of the value the list lacks show as warning chips and stay in the value. */
  readonly allowUnknown?: boolean;
  readonly filter?: (item: PickerItem) => boolean;
  readonly ariaLabel?: string;
  readonly id?: string;
  readonly variant?: "popover" | "field";
  /** Single mode: a button with this text (shown while a value is chosen) gives the value up: `onChange("")`. */
  readonly clearLabel?: string;
};
export type EntityPickerProps =
  | (Common & { readonly multiple?: false; readonly value: string | null; readonly onChange: (id: string) => void })
  | (Common & { readonly multiple: true; readonly value: readonly string[]; readonly onChange: (ids: string[]) => void });

export function EntityPicker(props: EntityPickerProps) {
  const { kind, disabled, placeholder, trigger, allowUnknown = false, filter, ariaLabel, id, variant = "field", clearLabel } = props;
  const descriptor = KINDS[kind];
  const source = descriptor.useItems();
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const multiple = props.multiple === true;
  const values: readonly string[] = props.multiple === true ? props.value : props.value === null ? [] : [props.value];
  if (source.hidden) {
    return null;
  }
  const items = filter === undefined ? source.items : source.items.filter(filter);
  const unknown = unknownOf(values, source.items.map((one) => one.id), allowUnknown && source.status === "success");
  const nameOf = (one: string): string => source.items.find((row) => row.id === one)?.label ?? one;
  const label = ariaLabel ?? `Choose ${descriptor.noun}`;

  const choose = (one: string): void => {
    if (props.multiple === true) {
      props.onChange(toggleValue(values, one));
    } else {
      props.onChange(one);
      setOpen(false);
      button.current?.focus();
    }
  };
  const backspace = (event: KeyboardEvent): void => {
    if (props.multiple === true && event.key === "Backspace" && values.length > 0) {
      event.preventDefault();
      props.onChange(dropLast(values));
    }
  };
  const shown = multiple ? (values.length === 0 ? (placeholder ?? `Choose ${descriptor.noun}s`) : `${values.length} selected`) : values[0] === undefined ? (placeholder ?? `Choose ${descriptor.noun}`) : nameOf(values[0]);
  const face = (
    <>
      <span className={cn("min-w-0 flex-1 truncate text-left", values.length === 0 && "text-muted-foreground")}>{shown}</span>
      <ChevronDownIcon aria-hidden />
    </>
  );
  const list = <EntityList icon={descriptor.icon} input={input} items={items} status={source.status} noun={descriptor.noun} values={values} multiple={multiple} label={label} onChoose={choose} onBackspace={backspace} />;
  const chips = multiple && values.length > 0 ? <Chips icon={descriptor.icon} values={values} unknown={unknown} nameOf={nameOf} disabled={disabled === true} onRemove={(one) => props.multiple === true && props.onChange(values.filter((value) => value !== one))} /> : null;
  const single = !multiple && unknown.length > 0 ? <Warning name={unknown[0]!} /> : null;

  if (variant === "popover") {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={trigger ?? <Button type="button" variant="outline" id={id} role="combobox" aria-haspopup="listbox" aria-label={label} disabled={disabled} className="w-full justify-start" />}>{trigger === undefined ? face : undefined}</PopoverTrigger>
        <PopoverContent align="start" initialFocus={input} className="w-[min(30rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
          {list}
        </PopoverContent>
      </Popover>
    );
  }
  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <Button
        ref={button}
        type="button"
        variant="outline"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        className="w-full justify-start"
        onClick={() => setOpen(!open)}
        onKeyDown={backspace}
      >
        {face}
      </Button>
      {chips}
      {single}
      {clearLabel !== undefined && !multiple && values.length > 0 && !disabled ? (
        <Button type="button" variant="link" size="xs" className="h-auto w-fit p-0" onClick={() => props.onChange("")}>
          {clearLabel}
        </Button>
      ) : null}
      {open ? (
        <InlinePanel onClose={close}>
          {list}
        </InlinePanel>
      ) : null}
    </div>
  );
}

function Warning({ name }: { readonly name: string }) {
  return (
    <Badge variant="outline" data-unknown={name} title="Not found on this machine" className="w-fit border-amber-500/60 text-amber-600 dark:text-amber-400">
      <TriangleAlertIcon aria-hidden />
      {name}
    </Badge>
  );
}

function Chips({ icon: Icon, values, unknown, nameOf, disabled, onRemove }: { readonly icon?: LucideIcon | undefined; readonly values: readonly string[]; readonly unknown: readonly string[]; readonly nameOf: (id: string) => string; readonly disabled: boolean; readonly onRemove: (id: string) => void }) {
  return (
    <ul aria-label="Selected" className="flex flex-wrap gap-1.5">
      {values.map((one) => {
        const off = unknown.includes(one);
        return (
          <li key={one} data-chip={one} {...(off ? { "data-unknown": "" } : {})}>
            <Badge variant={off ? "outline" : "secondary"} title={off ? "Not found on this machine" : undefined} className={cn("gap-1", off && "border-amber-500/60 text-amber-600 dark:text-amber-400")}>
              {off ? <TriangleAlertIcon aria-hidden /> : Icon === undefined ? null : <Icon aria-hidden />}
              {nameOf(one)}
              <button type="button" aria-label={`Remove ${nameOf(one)}`} disabled={disabled} className="rounded-full outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => onRemove(one)}>
                <XIcon aria-hidden className="size-3" />
              </button>
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

type ListProps = {
  readonly icon?: LucideIcon | undefined;
  readonly input: RefObject<HTMLInputElement | null>;
  readonly items: readonly PickerItem[];
  readonly status: "pending" | "error" | "success";
  readonly noun: string;
  readonly values: readonly string[];
  readonly multiple: boolean;
  readonly label: string;
  readonly onChoose: (id: string) => void;
  readonly onBackspace: (event: KeyboardEvent) => void;
};

function EntityList({ icon: Icon, input, items, status, noun, values, multiple, label, onChoose, onBackspace }: ListProps) {
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const { rows, more } = visibleRows(items, query);
  const options = (): HTMLElement[] => [...(root.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    if (target === input.current) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        options()[0]?.focus();
      } else if (event.key === "Backspace" && query === "") {
        onBackspace(event);
      } else if (event.key === "Enter" && rows[0] !== undefined && rows[0].disabledReason === undefined) {
        event.preventDefault();
        onChoose(rows[0].id);
      }
      return;
    }
    const all = options();
    const at = all.indexOf(target);
    if (at < 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      all[at + 1]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      (at === 0 ? input.current : all[at - 1])?.focus();
    } else if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      target.click();
    }
  };
  return (
    <div ref={root} className="flex flex-col" onKeyDown={onKeyDown}>
      <InputGroup className="m-2 w-auto">
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput ref={input} value={query} placeholder={`Search ${noun}s`} aria-label={`Search ${noun}s`} onChange={(event) => setQuery(event.target.value)} />
      </InputGroup>
      <ul role="listbox" aria-label={label} aria-multiselectable={multiple} className="flex max-h-72 flex-col gap-0.5 overflow-y-auto p-1">
        {rows.map((row) => {
          const chosen = values.includes(row.id);
          const off = row.disabledReason !== undefined;
          return (
            <li
              key={row.id}
              role="option"
              tabIndex={-1}
              aria-selected={chosen}
              aria-disabled={off}
              data-row={row.id}
              className={cn("flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm outline-none hover:bg-muted focus-visible:bg-muted", off && "cursor-not-allowed opacity-60 hover:bg-transparent")}
              onClick={() => (off ? undefined : onChoose(row.id))}
            >
              <span className="mt-0.5 size-4 shrink-0">{chosen ? <CheckIcon aria-hidden className="size-4" /> : null}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2">
                  {Icon === undefined ? null : <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
                  <span className="truncate font-medium">{row.label}</span>
                  {row.badge === undefined ? null : <Badge variant="secondary">{row.badge}</Badge>}
                </span>
                {row.description === undefined || row.description === "" ? null : <span className="text-xs text-muted-foreground">{row.description}</span>}
                {row.group === undefined ? null : <span className="text-xs text-muted-foreground">{row.group}</span>}
                {row.disabledReason === undefined ? null : <span className="text-xs text-destructive">{row.disabledReason}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {status === "pending" ? <p className="px-3 pb-2 text-xs text-muted-foreground">Loading...</p> : null}
      {status === "error" ? <p role="alert" className="px-3 pb-2 text-xs text-destructive">The {noun}s could not be loaded.</p> : null}
      {status === "success" && rows.length === 0 ? <p className="px-3 pb-2 text-xs text-muted-foreground">No {noun} matches.</p> : null}
      {more ? <p data-more className="px-3 pb-2 text-xs text-muted-foreground">More {noun}s match: type to search.</p> : null}
    </div>
  );
}
