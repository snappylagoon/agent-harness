import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, ListIcon, SearchIcon, StarIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { FadeText } from "@/components/ui/fade-text";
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
import { ProviderRail } from "./ProviderRail";
import { AiIconScope, iconOf } from "./AiIcons";
import type { AiIconQuery } from "./AiIcons";
import { useOfferings } from "./Offerings";
import { LimitsView } from "./LimitsView";


export const FIELD_STORAGE_KEY = "models.field";

export type ReasoningProp = { readonly value: string; readonly onChange: (level: string) => void; readonly onReset?: () => void };

export type ModelListProps = {
  readonly input: RefObject<HTMLInputElement | null>;
  readonly entries: readonly ModelEntry[];
  readonly value: string;
  readonly onChoose: (address: string) => void;
  readonly emptyLabel?: string;
  readonly defaultAddress?: string;
  readonly filter?: (entry: ModelEntry) => boolean;
  readonly reasoning?: ReasoningProp;
  readonly pinned?: ReactNode;
  readonly variant?: "popover" | "field";
  readonly storageKey?: string;
};

export function Mark({ name, icon, className }: { readonly name: string; readonly icon?: AiIconQuery; readonly className?: string }) {
  return <AiMark name={name} {...icon} {...(className === undefined ? {} : { className })} />;
}

export function InlinePanel({ onClose, children, className }: { readonly onClose: () => void; readonly children: ReactNode; readonly className?: string }) {
  return (
    <div
      data-slot="inline-picker"
      className={cn("overflow-hidden rounded-md border bg-popover text-popover-foreground", className)}
      onKeyDown={(event) => {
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
  readonly entries?: readonly ModelEntry[] | undefined;
  readonly value: string;
  readonly onChange: (address: string) => void;
  readonly emptyLabel: string;
  readonly defaultAddress?: string;
  readonly filter?: (entry: ModelEntry) => boolean;
  readonly reasoning?: ReasoningProp;
  readonly pinned?: ReactNode;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly id?: string;
  readonly variant?: "popover" | "field";
  readonly storageKey?: string;
};

export function labelOf(entries: readonly ModelEntry[], value: string, emptyLabel: string): { readonly text: string; readonly offered: boolean } {
  if (value === "") {
    return { text: emptyLabel, offered: true };
  }
  const entry = entries.find((one) => one.address === value);
  return entry === undefined ? { text: value, offered: false } : { text: entry.name, offered: true };
}

export function ModelPicker({ entries: choices, value, onChange, emptyLabel, defaultAddress, filter, reasoning, pinned, disabled, ariaLabel = "Choose model", id, variant = "field", storageKey }: ModelPickerProps) {
  const addressDescriptionId = useId();
  const offerings = useOfferings();
  const entries = useMemo(() => choices ?? (offerings.data ?? []).map(entryOf), [choices, offerings.data]);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const effective = value === "" && defaultAddress !== undefined && entries.some((one) => one.address === defaultAddress) ? defaultAddress : value;
  const shown = labelOf(entries, effective, emptyLabel);
  const entry = entries.find((one) => one.address === effective);
  const effort = reasoning === undefined ? "" : carryEffort(entry, reasoning.value);
  const title = [shown.text, effort === "" ? "" : effortLabel(effort, entry?.groupId.startsWith("harness:"))].filter(Boolean).join(" ");
  const addressDescription = [effective, effort === "" ? "" : effortLabel(effort, entry?.groupId.startsWith("harness:"))].filter(Boolean).join(" ");
  const marked = defaultAddress !== undefined && effective === defaultAddress;
  const keyed = storageKey ?? (variant === "field" ? FIELD_STORAGE_KEY : undefined);
  const content = (onChoose: (address: string) => void, kind: "popover" | "field") => (
    <ModelList input={input} entries={entries} value={value} onChoose={onChoose} emptyLabel={emptyLabel} variant={kind} {...(defaultAddress === undefined ? {} : { defaultAddress })} {...(filter === undefined ? {} : { filter })} {...(reasoning === undefined ? {} : { reasoning })} pinned={pinned} {...(keyed === undefined ? {} : { storageKey: keyed })} />
  );
  const face = (
    <>
      {effective === "" ? <Mark name="" /> : <Mark name={entry?.groupName ?? effective} icon={iconOf(entry, effective)} />}
      <FadeText title={title} className="text-left">{title}</FadeText>
      {marked ? <DefaultMark /> : null}
      {shown.offered ? null : <span className="shrink-0 text-xs text-muted-foreground">not offered</span>}
      <ChevronDownIcon aria-hidden className="ml-auto" />
    </>
  );
  if (variant === "popover") {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <span id={addressDescriptionId} hidden>{addressDescription}</span>
        <PopoverTrigger render={<Button type="button" variant="outline" id={id} aria-label={ariaLabel} aria-describedby={effective === "" ? undefined : addressDescriptionId} disabled={disabled} className="w-full min-w-0 justify-start" />}>{face}</PopoverTrigger>
        <PopoverContent align="start" initialFocus={input} className="w-[min(30rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
          {content((address) => {
            onChange(address);
            if (reasoning === undefined) setOpen(false);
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
      <Button ref={trigger} type="button" variant="outline" id={id} aria-label={ariaLabel} aria-describedby={effective === "" ? undefined : addressDescriptionId} aria-expanded={open} disabled={disabled} className="w-full min-w-0 justify-start" onClick={() => setOpen(!open)}>
        {face}
      </Button>
      <span id={addressDescriptionId} hidden>{addressDescription}</span>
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
  const addressDescriptionId = useId();
  const entries = useMemo(() => (filter === undefined ? all : all.filter(filter)), [all, filter]);
  const groups = useMemo(() => chipGroups(entries), [entries]);
  const field = variant === "field";
  const selected = all.find((one) => one.address === value);
  const unknown = value !== "" && selected === undefined;
  const defaultEntry = defaultAddress === undefined ? undefined : all.find((one) => one.address === defaultAddress);
  const [favorites, setFavorites] = useState(loadFavorites);
  const [chip, setChip] = useState(() => startChip(loadChip(storageKey), groups, favorites));
  const activeChip = chip === FAVORITES_CHIP ? FAVORITES_CHIP : startChip(chip, groups, favorites);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (field) {
      input.current?.focus();
    }
  }, [field, input]);

  useLayoutEffect(() => {
    const row = root.current?.querySelector<HTMLElement>("[data-row][aria-current]");
    const list = row?.closest<HTMLElement>(".overflow-y-auto");
    if (row === null || row === undefined || list === null || list === undefined) return;
    const at = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTop = Math.max(0, at - (list.clientHeight - row.offsetHeight) / 2);
  }, []);

  const rail = !field;
  const chips = useMemo(
    (): readonly ChipSpec[] => [
      { id: FAVORITES_CHIP, label: "Favorites", iconOnly: true, mark: <span className="flex size-4 shrink-0 items-center justify-center"><StarIcon aria-hidden className="size-3.5" /></span> },
      { id: ALL_CHIP, label: "All", plain: true, mark: <ListIcon aria-hidden className={cn("size-4 shrink-0", rail ? "text-current" : "text-muted-foreground")} /> },
      ...groups.map((one) => ({ id: one.id, label: one.name, mark: <AiMark name={one.name} size={rail ? AiMarkSize.Md : AiMarkSize.Sm} provider={providerOfGroup(one)} scope={AiIconScope.Provider} className={rail ? "bg-transparent text-current" : undefined} /> })),
    ],
    [groups, rail],
  );
  const shown = useMemo(() => visibleGroups(entries, groups, activeChip, query, favorites), [entries, groups, activeChip, query, favorites]);
  const rows = useMemo(() => displayOrder(shown), [shown]);
  const reasoningModel = value === "" ? defaultEntry : selected;
  const effort = carryEffort(reasoningModel, reasoning?.value ?? "");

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

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.target as Node)) {
      return;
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
    const onRail = target.closest("[data-slot=provider-rail]") !== null;
    const buttons = [...(root.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const action = modelKeyOf(event.key, { onRow, onStar, onChip, onRail, onSearch: target === input.current, hasRows: rows[0] !== undefined });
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
        event.stopPropagation();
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

  const headings = activeChip === FAVORITES_CHIP || activeChip === ALL_CHIP;
  let position = 0;
  return (
    <div ref={root} className={cn("flex min-w-0 flex-col", field ? "h-80" : "h-[min(34rem,calc(100vh-6rem))] min-h-72")} onKeyDownCapture={onKeyDown}>
      <div className="shrink-0 p-2 pb-1">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput ref={input} aria-label="Search models" placeholder="Search models..." value={query} autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
        </InputGroup>
      </div>
      {pinned}
      {rail ? null : <ChipRow chips={chips} value={activeChip} onSelect={choose} marks={!field} chipClassName={CHIP} />}
      <div className={cn("flex min-h-0 flex-1 border-t", rail ? "flex-row" : "flex-col")}>
        {rail ? <ProviderRail chips={chips} value={activeChip} onSelect={choose} /> : null}
        <FadeScroll axis="y" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-2 pb-2">
        {unknown ? (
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
                    const addressId = `${addressDescriptionId}-${index}`;
                    const chosen = entry.address === value;
                    const starred = favorites.includes(entry.address);
                    const action = starred ? "Remove from favorites" : "Add to favorites";
                    return (
                      <li key={entry.address} className="group/row relative">
                        <button
                          type="button"
                          data-row
                          aria-label={entry.address}
                          aria-describedby={addressId}
                          aria-pressed={chosen}
                          aria-current={chosen || undefined}
                          aria-keyshortcuts={index < SHORTCUT_COUNT ? `Control+${index + 1}` : undefined}
                          onClick={() => pick(entry)}
                          className="flex w-full items-center gap-2 rounded-md py-1.5 pr-24 pl-2 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-muted/60"
                        >
                          <AiMark name={entry.name} {...iconOf(entry, entry.address)} scope={AiIconScope.Lab} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2"><span className="truncate">{entry.name}</span>{entry.address === defaultAddress ? <DefaultMark variant="text" /> : null}</span>
                            <span id={addressId} hidden={!field} className={field ? "block truncate text-xs text-muted-foreground" : undefined}>{entry.address}</span>
                            <LimitsView limits={entry.limits} compact />
                          </span>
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
        </FadeScroll>
      </div>
      {reasoning === undefined ? null : <ReasoningControl selected={reasoningModel} modelName={reasoningModel === undefined ? "" : shortName(reasoningModel, groups.find((one) => one.id === reasoningModel.groupId))} effort={effort} onChange={reasoning.onChange} onReset={reasoning.onReset} stable={pinned !== undefined} />}
    </div>
  );
}

const providerOfGroup = (group: ModelGroup): string | null => group.entries[0]?.providerId ?? null;

const CHIP = FILTER_CHIP;


function ReasoningControl({ selected, modelName, effort, onChange, onReset, stable = false }: { selected: ModelEntry | undefined; modelName: string; effort: string; onChange: (effort: string) => void; onReset?: (() => void) | undefined; stable?: boolean }) {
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
    <section aria-label="Reasoning" className="shrink-0 border-t px-3 py-1.5">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
        <span className="flex items-baseline gap-2">
          <span className="text-muted-foreground">Reasoning</span>
          {levels.length === 0 ? null : <span className="font-medium">{spoken(at)}</span>}
        </span>
        {onReset === undefined
          ? <span className="truncate text-xs text-muted-foreground">{modelName}</span>
          : <Button type="button" variant="ghost" size="sm" onClick={onReset}>Use default effort</Button>}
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
        <div aria-hidden className="relative mt-1 h-4 text-xs">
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
      {note === null && !stable ? null : <p className={cn("mt-1 text-xs text-muted-foreground", stable && "min-h-4")}>{note}</p>}
    </section>
  );
}
