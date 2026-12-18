import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, ListIcon, SearchIcon, StarIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { DefaultMark } from "@/components/ui/default-mark";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { assertNever } from "@agent-harness/client-sdk";
import { ALL_CHIP, FAVORITES_CHIP, SHORTCUT_COUNT, carryEffort, chipGroups, displayOrder, effortLabel, entryOf, loadChip, loadFavorites, saveChip, saveFavorites, shortName, shortcutIndex, startChip, toggleFavorite, visibleGroups } from "../chat/Models";
import type { ModelEntry } from "../chat/Models";
import { ReasoningChoiceKind } from "../chat/Models";
import type { ModelGroup } from "../chat/Models";
import { ModelKey, modelKeyOf } from "../chat/ModelKeys";
import { AiMark, AiMarkSize } from "./AiIcon";
import { ChipRow, FILTER_CHIP } from "./ChipRow";
import type { ChipSpec } from "./ChipRow";
import { AiIconScope, iconOf } from "./AiIcons";
import type { AiIconQuery } from "./AiIcons";
import { useOfferings } from "./Offerings";

// The model picker: a list of the enabled models (search, filter chips, rows grouped by maker, favourites, Ctrl+1 to Ctrl+4) that answers an ADDRESS
// (`provider:model`, "" for the empty row). `ModelSelector` (the composer's popover) and the form fields of the settings screens use it.
// `variant="field"` is a full-width form trigger and draws the list INLINE (under the trigger, in the flow of the form), never as a nested popover:
// inside a Dialog a floating popover cannot be tested on happy-dom and fights the dialog's focus trap.

/** The chip row of the form fields keeps its own key: a form does not overwrite (or adopt) the chip the composer remembers. Favourites are SHARED
 *  by design (one star list for every picker of the browser, `loadFavorites`), so there is no key for them. */
export const FIELD_STORAGE_KEY = "models.field";

export type ReasoningProp = { readonly value: string; readonly onChange: (level: string) => void };

export type ModelListProps = {
  readonly input: RefObject<HTMLInputElement | null>;
  readonly entries: readonly ModelEntry[];
  readonly value: string;
  readonly onChoose: (address: string) => void;
  /** The row that clears the choice; without it the list has no such row. */
  readonly emptyLabel?: string;
  /** The address that runs when none is chosen. With it, the clearing row names that model (marked as the default) instead of `emptyLabel`, and its own row is marked too. */
  readonly defaultAddress?: string;
  readonly filter?: (entry: ModelEntry) => boolean;
  /** Only when given the reasoning footer shows (the agent form omits it). */
  readonly reasoning?: ReasoningProp;
  /** A section pinned under the list, above the reasoning footer (the composer's Harness section). */
  readonly pinned?: ReactNode;
  readonly variant?: "popover" | "field";
  /** Namespaces the remembered chip; unset = the composer's own key. */
  readonly storageKey?: string;
};

/** The mark of a model: its maker's icon when one is known (`icon`, docs/AI_ICONS.md), else a letter, in the same square. */
export function Mark({ name, icon, className }: { readonly name: string; readonly icon?: AiIconQuery; readonly className?: string }) {
  return <AiMark name={name} {...icon} {...(className === undefined ? {} : { className })} />;
}

/**
 * The list drawn inline in the flow of a form (a Dialog's body): a bordered panel that closes on Escape without closing the Dialog. The entity
 * picker reuses it.
 */
export function InlinePanel({ onClose, children, className }: { readonly onClose: () => void; readonly children: ReactNode; readonly className?: string }) {
  return (
    <div
      data-slot="inline-picker"
      className={cn("overflow-hidden rounded-md border bg-popover text-popover-foreground", className)}
      onKeyDown={(event) => {
        // an Escape from a floating list portaled out of the panel (the chip row's overflow list) closes that list only
        if (event.key === "Escape" && event.currentTarget.contains(event.target as Node)) {
          event.stopPropagation();
          event.preventDefault();
          onClose();
        }
      }}
    >
      {children}
    </div>
  );
}

export type ModelPickerProps = {
  readonly value: string;
  readonly onChange: (address: string) => void;
  readonly emptyLabel: string;
  /** The model that runs when none is chosen: an empty value then shows its name, marked as the default (the mark also shows on it when chosen). */
  readonly defaultAddress?: string;
  readonly filter?: (entry: ModelEntry) => boolean;
  readonly reasoning?: ReasoningProp;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly id?: string;
  readonly variant?: "popover" | "field";
  readonly storageKey?: string;
};

/** The label of a trigger: the human name, the empty label, or (an address no enabled offering has) the raw address. */
export function labelOf(entries: readonly ModelEntry[], value: string, emptyLabel: string): { readonly text: string; readonly offered: boolean } {
  if (value === "") {
    return { text: emptyLabel, offered: true };
  }
  const entry = entries.find((one) => one.address === value);
  return entry === undefined ? { text: value, offered: false } : { text: entry.name, offered: true };
}

export function ModelPicker({ value, onChange, emptyLabel, defaultAddress, filter, reasoning, disabled, ariaLabel = "Choose model", id, variant = "field", storageKey }: ModelPickerProps) {
  const offerings = useOfferings();
  const entries = useMemo(() => (offerings.data ?? []).map(entryOf), [offerings.data]);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const effective = value === "" && defaultAddress !== undefined && entries.some((one) => one.address === defaultAddress) ? defaultAddress : value;
  const shown = labelOf(entries, effective, emptyLabel);
  const entry = entries.find((one) => one.address === effective);
  const marked = defaultAddress !== undefined && effective === defaultAddress;
  const keyed = storageKey ?? (variant === "field" ? FIELD_STORAGE_KEY : undefined);
  const content = (onChoose: (address: string) => void, kind: "popover" | "field") => (
    <ModelList input={input} entries={entries} value={value} onChoose={onChoose} emptyLabel={emptyLabel} variant={kind} {...(defaultAddress === undefined ? {} : { defaultAddress })} {...(filter === undefined ? {} : { filter })} {...(reasoning === undefined ? {} : { reasoning })} {...(keyed === undefined ? {} : { storageKey: keyed })} />
  );
  const face = (
    <>
      {effective === "" ? <Mark name="" /> : <Mark name={entry?.groupName ?? effective} icon={iconOf(entry, effective)} />}
      <span className="min-w-0 truncate text-left">{shown.text}</span>
      {marked ? <DefaultMark /> : null}
      <span className="flex-1" />
      {shown.offered ? null : <span className="shrink-0 text-xs text-muted-foreground">not offered</span>}
      <ChevronDownIcon aria-hidden />
    </>
  );
  if (variant === "popover") {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button type="button" variant="outline" id={id} aria-label={ariaLabel} disabled={disabled} className="w-full justify-start" />}>{face}</PopoverTrigger>
        <PopoverContent align="start" initialFocus={input} className="w-[min(30rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
          {content((address) => {
            onChange(address);
            setOpen(false);
          }, "popover")}
        </PopoverContent>
      </Popover>
    );
  }
  const close = (): void => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <Button ref={trigger} type="button" variant="outline" id={id} aria-label={ariaLabel} aria-expanded={open} disabled={disabled} className="w-full justify-start" onClick={() => setOpen(!open)}>
        {face}
      </Button>
      {open ? (
        <InlinePanel onClose={close}>
          {content((address) => {
            onChange(address);
            close();
          }, "field")}
        </InlinePanel>
      ) : null}
    </div>
  );
}

export function ModelList({ input, entries: all, value, onChoose, emptyLabel, defaultAddress, filter, reasoning, pinned, variant = "popover", storageKey }: ModelListProps) {
  const entries = useMemo(() => (filter === undefined ? all : all.filter(filter)), [all, filter]);
  const groups = useMemo(() => chipGroups(entries), [entries]);
  const field = variant === "field";
  const selected = all.find((one) => one.address === value);
  const unknown = value !== "" && selected === undefined;
  const defaultEntry = defaultAddress === undefined ? undefined : all.find((one) => one.address === defaultAddress);
  const [favorites, setFavorites] = useState(loadFavorites);
  const [chip, setChip] = useState(() => startChip(loadChip(storageKey), groups, favorites));
  const activeChip = startChip(chip, groups, favorites);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);

  // an inline list opens with the search focused (a popover is focused by its own `initialFocus`)
  useEffect(() => {
    if (field) {
      input.current?.focus();
    }
  }, [field, input]);

  const chips = useMemo(
    (): readonly ChipSpec[] => [
      { id: FAVORITES_CHIP, label: "Favorites", iconOnly: true, mark: <span className="flex size-4 shrink-0 items-center justify-center"><StarIcon aria-hidden className="size-3.5" /></span> },
      { id: ALL_CHIP, label: "All", plain: true, mark: <ListIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> },
      ...groups.map((one) => ({ id: one.id, label: one.name, mark: <AiMark name={one.name} size={AiMarkSize.Sm} provider={providerOfGroup(one)} scope={AiIconScope.Provider} /> })),
    ],
    [groups],
  );
  const shown = useMemo(() => visibleGroups(entries, groups, activeChip, query, favorites), [entries, groups, activeChip, query, favorites]);
  const rows = useMemo(() => displayOrder(shown), [shown]);
  const effort = carryEffort(selected, reasoning?.value ?? "");

  const pick = (entry: ModelEntry): void => onChoose(entry.address);
  const star = (address: string): void => {
    const next = toggleFavorite(favorites, address);
    setFavorites(next);
    saveFavorites(next);
  };
  const choose = (next: string): void => {
    setChip(next);
    saveChip(next, storageKey);
  };

  // Ctrl+1 to Ctrl+4 choose one of the first four rows as drawn; the arrows walk the rows (ArrowRight and ArrowLeft go between a row and its
  // star, ArrowDown from a chip enters the list); Enter in the search chooses the first row.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.target as Node)) {
      return; // a key from a floating list portaled out of this one (the chip row's overflow list)
    }
    if (event.ctrlKey && !event.altKey && !event.metaKey) {
      const index = shortcutIndex(event.key, rows.length);
      if (index !== null) {
        event.preventDefault();
        pick(rows[index]!);
      }
      return;
    }
    const target = event.target as HTMLElement;
    const onRow = target.hasAttribute("data-row");
    const onStar = target.hasAttribute("data-star");
    const onChip = target.hasAttribute("data-chip");
    const buttons = [...(root.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const action = modelKeyOf(event.key, { onRow, onStar, onChip, onSearch: target === input.current, hasRows: rows[0] !== undefined });
    switch (action) {
      case ModelKey.RowToStar:
        event.preventDefault();
        target.parentElement?.querySelector<HTMLElement>("[data-star]")?.focus();
        return;
      case ModelKey.StarToRow:
        event.preventDefault();
        target.closest("li")?.querySelector<HTMLElement>("[data-row]")?.focus();
        return;
      case ModelKey.PickFirst:
        event.preventDefault();
        pick(rows[0]!);
        return;
      case ModelKey.ChipToList:
        event.preventDefault();
        buttons[0]?.focus();
        return;
      case ModelKey.Walk: {
        const here = onStar ? target.closest("li")?.querySelector<HTMLElement>("[data-row]") : target;
        const next = buttons.indexOf(here as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1);
        event.preventDefault();
        (next < 0 ? input.current : buttons[Math.min(next, buttons.length - 1)])?.focus();
        return;
      }
      case ModelKey.Pass:
        return;
      default:
        assertNever(action, "model key");
    }
  };

  // the heading of a group is redundant under a chip of one provider
  const headings = activeChip === FAVORITES_CHIP || activeChip === ALL_CHIP;
  let position = 0;
  return (
    <div ref={root} className={cn("flex min-w-0 flex-col", field ? "h-80" : "h-[min(30rem,calc(100vh-6rem))] min-h-72")} onKeyDown={onKeyDown}>
      <div className="shrink-0 p-2 pb-1">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput ref={input} aria-label="Search models" placeholder="Search models..." value={query} autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
        </InputGroup>
      </div>
      <ChipRow chips={chips} value={activeChip} onSelect={choose} marks={!field} chipClassName={CHIP} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t px-2 pb-2">
        {unknown ? (
          // an address no enabled offering has stays as the value, savable as it is (never blank, never reset)
          <button
            type="button"
            data-unknown
            aria-current
            className="mt-1 flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onChoose(value)}
          >
            <span className="truncate">{value}</span>
            <span className="shrink-0 text-xs text-muted-foreground">not offered</span>
            <CheckIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ) : null}
        {rows.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">{query.trim() !== "" ? "No model matches." : "Star a model to find it here."}</p>
        ) : (
          <div role="group" aria-label="Models" className="flex flex-col">
            {shown.map((group) => (
              <section key={group.id} aria-label={group.name}>
                {headings ? (
                  <h3 className="sticky top-0 z-10 flex items-baseline gap-1.5 bg-popover px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                    <AiMark name={group.name} size={AiMarkSize.Sm} provider={providerOfGroup(group)} scope={AiIconScope.Provider} className="self-center" />
                    {group.name}
                    <span className="font-normal">{group.entries.length}</span>
                  </h3>
                ) : null}
                <ul className="flex flex-col gap-0.5 pt-1">
                  {group.entries.map((entry) => {
                    const index = position++;
                    const chosen = entry.address === value;
                    const starred = favorites.includes(entry.address);
                    const action = starred ? "Remove from favorites" : "Add to favorites";
                    return (
                      <li key={entry.address} className="group/row relative">
                        <button
                          type="button"
                          data-row
                          aria-current={chosen || undefined}
                          aria-keyshortcuts={index < SHORTCUT_COUNT ? `Control+${index + 1}` : undefined}
                          onClick={() => pick(entry)}
                          className="flex w-full items-center gap-2 rounded-md py-1.5 pr-24 pl-2 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-muted/60"
                        >
                          <AiMark name={entry.name} {...iconOf(entry, entry.address)} scope={AiIconScope.Lab} />
                          <span className="truncate">{entry.name}</span>
                          {entry.address === defaultAddress ? <DefaultMark variant="text" /> : null}
                          {field ? <span className="truncate text-xs text-muted-foreground">{entry.address}</span> : null}
                          {chosen ? <CheckIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : null}
                        </button>
                        <div className="absolute inset-y-0 right-1.5 flex items-center gap-1">
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  data-star
                                  aria-label={`${action}: ${entry.name}`}
                                  onClick={() => star(entry.address)}
                                  className={cn(
                                    "flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100",
                                    starred && "text-foreground [@media(hover:hover)]:opacity-100",
                                  )}
                                />
                              }
                            >
                              <StarIcon aria-hidden className={cn("size-3.5", starred && "fill-current")} />
                            </TooltipTrigger>
                            <TooltipContent>{action}</TooltipContent>
                          </Tooltip>
                          {index < SHORTCUT_COUNT ? (
                            <kbd aria-hidden className="rounded-md bg-muted px-1.5 py-0.5 font-sans text-xs text-muted-foreground group-hover/row:bg-background">
                              Ctrl+{index + 1}
                            </kbd>
                          ) : (
                            <span aria-hidden className="w-[3.1rem]" />
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
        {query.trim() !== "" || emptyLabel === undefined ? null : (
          <button
            type="button"
            aria-current={value === "" || undefined}
            className="mt-auto flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current]:text-foreground"
            onClick={() => onChoose("")}
          >
            <AiMark name="" size={AiMarkSize.Sm} />
            {defaultEntry === undefined ? emptyLabel : defaultEntry.name}
            {defaultEntry === undefined ? null : <DefaultMark variant="text" />}
            {value === "" ? <CheckIcon aria-hidden className="size-4" /> : null}
          </button>
        )}
      </div>
      {pinned}
      {reasoning === undefined ? null : <ReasoningControl selected={selected} modelName={selected === undefined ? "" : shortName(selected, groups.find((one) => one.id === selected.groupId))} effort={effort} onChange={reasoning.onChange} stable={pinned !== undefined} />}
    </div>
  );
}

/** The provider that serves a group: every entry of a group has the same one. */
const providerOfGroup = (group: ModelGroup): string | null => group.entries[0]?.providerId ?? null;

/** The chip row of an inline list (`field`) sizes the panel in a form, so its chips carry no mark: the group headings below do. */
const CHIP = FILTER_CHIP;


/** The level of the chosen model as a slider pinned under the list: a step per level it honours, the names under the track. */
function ReasoningControl({ selected, modelName, effort, onChange, stable = false }: { selected: ModelEntry | undefined; modelName: string; effort: string; onChange: (effort: string) => void; stable?: boolean }) {
  const levels = selected?.efforts ?? [];
  const at = Math.max(0, levels.findIndex((level) => level === effort));
  const note =
    selected === undefined
      ? "The session's default model and reasoning level apply."
      : selected.reasoning === ReasoningChoiceKind.None
        ? "This model does not let you choose a reasoning level."
        : selected.reasoning === ReasoningChoiceKind.Unknown
          ? "Reasoning levels unknown."
          : levels.length === 1
            ? "This model reasons at one level only."
            : null;
  const native = selected?.groupId.startsWith("harness:") === true;
  const spoken = (index: number): string => effortLabel(levels[index] ?? "", native);
  return (
    <section aria-label="Reasoning" className="shrink-0 border-t px-3 py-2.5">
      <div className="mb-2 flex items-baseline justify-between gap-2 text-sm">
        <span className="flex items-baseline gap-2">
          <span className="text-muted-foreground">Reasoning</span>
          {levels.length === 0 ? null : <span className="font-medium">{spoken(at)}</span>}
        </span>
        <span className="truncate text-xs text-muted-foreground">{modelName}</span>
      </div>
      <div className="px-1.5">
        <Slider
          thumbLabel="Reasoning level"
          disabled={levels.length < 2}
          min={0}
          max={Math.max(1, levels.length - 1)}
          step={1}
          value={[at]}
          getAriaValueText={(_formatted, value) => spoken(value)}
          onValueChange={(value) => {
            const next = levels[Array.isArray(value) ? (value[0] ?? 0) : value];
            if (next !== undefined && next !== effort) {
              onChange(next);
            }
          }}
        />
        <div aria-hidden className="relative mt-1.5 h-4 text-xs">
          {levels.map((level, index) => (
            <span
              key={level}
              className={cn("absolute whitespace-nowrap", level === effort ? "font-medium text-foreground" : "text-muted-foreground max-sm:hidden")}
              style={{ left: `${levels.length < 2 ? 0 : (index / (levels.length - 1)) * 100}%`, transform: `translateX(-${levels.length < 2 || index === 0 ? 0 : index === levels.length - 1 ? 100 : 50}%)` }}
            >
              {effortLabel(level, native)}
            </span>
          ))}
        </div>
      </div>
      {note === null && !stable ? null : <p className={cn("mt-1.5 text-xs text-muted-foreground", stable && "min-h-8")}>{note}</p>}
    </section>
  );
}
