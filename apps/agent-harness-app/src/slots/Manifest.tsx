import { useQuery } from "@tanstack/react-query";
import { useResolvedSession } from "../features/navigation/WorkspaceNavigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CommandItem, CommandShortcut } from "@/components/ui/command";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { AgentClient } from "@agent-harness/client-sdk";
import { useClient } from "../client/ClientProvider";
import { MessageAction } from "../features/chat/MessageActions";
import { NavItemLink } from "../features/sidebar/NavItemLink";
import { Tip } from "../features/sidebar/Tip";
import { ModuleEntry as ModuleBody } from "../modules/ModuleEntry";
import { native } from "../native/Native";
import { Link, navigate, useHashPath } from "../router/Router";
import { useManifestActions } from "./Actions";
import { BlockView, PanelBody } from "./Blocks";
import { iconFor } from "./Icons";
import type { BadgeEntry, BadgeMethod, Bindings, BlockEntry, ButtonEntry, CommandEntry, Entry, LinkEntry, ModuleEntry, ModuleView, PanelEntry, ScreenEntry } from "./Narrow";
import { UiKind, bind, httpsUrl, readEntry, readModuleView } from "./Narrow";
import { ScreenBody } from "./Screens";
import type { AnyContribution, Contribution, PaletteSlotContext, SlotContexts, SlotPosition } from "./Slots";
import { UiSlot } from "./Slots";

// A served manifest entry as a contribution (docs/specs/UI_SLOTS.md). The entry is read defensively (`readEntry`), then one renderer per kind,
// each on the app's own components. What a slot hands a contribution (`SlotContexts`) becomes the bindings its text may use.

/** The served shape: an id, the plugin that registered it, and the entry as its author wrote it. */
export type UiView = { readonly id: string; readonly owner: string; readonly entry: unknown; /** Only a `module` entry has one: which plugin file the code is in (contract 5). */ readonly module?: unknown };

type AnyContext = Partial<SlotContexts[UiSlot]> & { readonly sessionId?: string; readonly projectId?: string; readonly turnId?: string; readonly turnState?: string; readonly toolName?: string; readonly input?: unknown; readonly output?: unknown; readonly sessionType?: string | null };

const bindingsOf = (ctx: AnyContext): Bindings => ({
  ...(ctx.sessionId === undefined ? {} : { sessionId: ctx.sessionId }),
  ...(ctx.projectId === undefined ? {} : { projectId: ctx.projectId }),
  sessionType: ctx.sessionType ?? null,
  ...(ctx.turnId === undefined ? {} : { turnId: ctx.turnId }),
  ...(ctx.turnState === undefined ? {} : { turnState: ctx.turnState }),
  ...(ctx.toolName === undefined ? {} : { toolName: ctx.toolName }),
  input: ctx.input,
  output: ctx.output,
});

/** The panel screen of a nav item or a tab: `/x/<owner>/<id>`. */
export const panelPath = (id: string): string => `/x/${id}`;

// â”€â”€ renderers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function ManifestButton({ entry, ctx, labeled = false }: { entry: ButtonEntry; ctx: AnyContext; labeled?: boolean }) {
  const given = bindingsOf(ctx);
  const { run, confirm } = useManifestActions(given);
  const Icon = iconFor(entry.icon);
  return (
    <>
      {labeled ? (
        <Button variant="outline" size="sm" data-ui-button={entry.label} onClick={() => run(entry.action)}>
          <Icon />
          {entry.label}
        </Button>
      ) : (
        <MessageAction label={entry.label} icon={<Icon />} onClick={() => run(entry.action)} />
      )}
      {confirm}
    </>
  );
}

/** A link in a note around the thread: an app route, or an https address the person confirms before it opens outside the app. */
function ManifestLink({ entry, ctx }: { entry: LinkEntry; ctx: AnyContext }) {
  const Icon = iconFor(entry.icon);
  const body = (
    <>
      <Icon className="size-3.5" />
      {entry.label}
    </>
  );
  const className = "inline-flex items-center gap-1 text-sm underline underline-offset-2";
  return entry.route === null ? (
    <button type="button" data-ui-link={entry.label} className={className} onClick={() => openOutside(entry.url ?? "")}>
      {body}
    </button>
  ) : (
    <Link to={bind(entry.route, bindingsOf(ctx))} data-ui-link={entry.label} className={className}>
      {body}
    </Link>
  );
}

/** What a note slot (around the thread, a turn or a message) shows: a block, a labelled button or a link, in a wrapper the slot's site does not add. */
function NoteEntry({ entry, ctx }: { entry: Entry; ctx: AnyContext }) {
  switch (entry.kind) {
    case UiKind.Button:
      return <ManifestButton entry={entry} ctx={ctx} labeled />;
    case UiKind.Link:
      return <ManifestLink entry={entry} ctx={ctx} />;
    case UiKind.KeyValue:
    case UiKind.Table:
    case UiKind.Markdown:
      return <BlockView block={entry as BlockEntry} given={bindingsOf(ctx)} />;
    default:
      return null;
  }
}

/** The side panel's entry: its title and its blocks, in a section of its own. */
function AsideEntry({ entry }: { entry: PanelEntry }) {
  return (
    <section data-ui-aside={entry.title} className="flex flex-col gap-2 rounded-lg border p-3">
      <h2 className="text-sm font-medium">{entry.title}</h2>
      <PanelBody blocks={entry.blocks} given={{}} />
    </section>
  );
}

const COUNTS: Readonly<Record<BadgeMethod, (client: AgentClient) => Promise<{ readonly items: readonly unknown[] }>>> = {
  "plugins.list": (client) => client.plugins.list({}),
  "skills.list": (client) => client.skills.list({}),
  "tools.list": (client) => client.tools.list({}),
  "commands.list": (client) => client.commands.list({}),
};

function ManifestBadge({ entry }: { entry: BadgeEntry }) {
  const client = useClient();
  const list = useQuery({ queryKey: ["ui", "badge", entry.method], queryFn: () => COUNTS[entry.method](client), retry: false });
  const count = list.data?.items.length ?? null;
  if (count === null || (entry.reduce === "present" && count === 0)) {
    return null;
  }
  const Icon = iconFor(entry.icon);
  const shown = entry.reduce === "count" ? `${entry.label}: ${count}` : entry.label;
  return (
    <Tip label={shown} side="bottom">
      <Badge variant="secondary" data-ui-badge={entry.label} aria-label={shown}>
        <Icon />
        {entry.reduce === "count" ? count : null}
      </Badge>
    </Tip>
  );
}

/** The external address button: the person confirms before it opens outside the app (as a link in a message does). */
function openOutside(url: string): void {
  const safe = httpsUrl(url);
  if (safe !== null && window.confirm(`Open this link outside the app?\n\n${safe}`)) {
    void native.openExternal(safe);
  }
}

// â”€â”€ one contribution per slot â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

type NavKind = LinkEntry | PanelEntry | ScreenEntry | CommandEntry | ModuleEntry;

const navLabel = (entry: NavKind): string => (entry.kind === UiKind.Link ? entry.label : entry.title);

/** Where a nav entry goes when pressed: its screen, its route, or nothing (an address or a command is run instead). */
const navTarget = (entry: NavKind, id: string): string | null => (entry.kind === UiKind.Panel || entry.kind === UiKind.Screen || entry.kind === UiKind.Module ? panelPath(id) : entry.kind === UiKind.Link ? entry.route : null);

function NavEntry({ entry, id, position }: { entry: NavKind; id: string; position: SlotPosition }) {
  const path = useHashPath().split("?")[0];
  const { run, confirm } = useManifestActions({ sessionId: useResolvedSession() });
  const Icon = iconFor(entry.icon);
  const icon = <Icon className="size-4" />;
  const to = navTarget(entry, id);
  const press = entry.kind === UiKind.Command ? () => run(entry.action) : () => openOutside(entry.kind === UiKind.Link ? (entry.url ?? "") : "");
  return (
    <>
      {to === null ? <NavItemLink label={navLabel(entry)} icon={icon} position={position} active={false} onPress={press} /> : <NavItemLink label={navLabel(entry)} icon={icon} position={position} active={path === to} to={to} />}
      {confirm}
    </>
  );
}

/** The same entry as an item of the Options menu (`place: "options"`). */
function OptionsEntry({ entry, id }: { entry: NavKind; id: string }) {
  const path = useHashPath().split("?")[0];
  const { run, confirm } = useManifestActions({ sessionId: useResolvedSession() });
  const Icon = iconFor(entry.icon);
  const to = navTarget(entry, id);
  return (
    <>
      <DropdownMenuItem
        data-ui-menu={navLabel(entry)}
        onClick={() => (to !== null ? navigate(to) : entry.kind === UiKind.Command ? run(entry.action) : openOutside(entry.kind === UiKind.Link ? (entry.url ?? "") : ""))}
      >
        <Icon aria-hidden="true" />
        {navLabel(entry)}
      </DropdownMenuItem>
      {confirm}
    </>
  );
}

/** What every entry passes to the registry besides its slot, id and order: the contract's rules for who wins, what hides and where it sits. */
const placement = (entry: Entry): Omit<Contribution, "slot" | "id" | "order" | "render"> => ({
  ...(entry.key === null ? {} : { key: entry.key }),
  ...(entry.when === undefined ? {} : { when: entry.when }),
  ...(entry.contract === undefined ? {} : { contract: entry.contract }),
  ...(entry.priority === undefined ? {} : { priority: entry.priority }),
  ...(entry.hidden ? { hidden: true } : {}),
  ...(entry.place === undefined ? {} : { place: entry.place }),
  ...(entry.after === undefined ? {} : { after: entry.after }),
  ...(entry.replaces === undefined ? {} : { replaces: entry.replaces }),
});

const bodyOf = (entry: PanelEntry | ScreenEntry, given: Bindings = {}) => (entry.kind === UiKind.Screen ? <ScreenBody entry={entry} given={given} /> : <PanelBody blocks={entry.blocks} given={given} />);

/** What a module entry draws: its code, loaded on first render, from the plugin the served view names. */
const moduleBody = (entry: ModuleEntry, module: ModuleView, id: string) => <ModuleBody title={entry.title} view={module} exportName={entry.exportName} entryId={id} slot={entry.slot} />;

const navItem = (entry: NavKind, id: string, module: ModuleView | null): Contribution<typeof UiSlot.AppNavItem> => ({
  ...placement(entry),
  slot: UiSlot.AppNavItem,
  id,
  order: entry.order,
  label: navLabel(entry),
  ...(entry.kind === UiKind.Panel || entry.kind === UiKind.Screen ? { panel: () => bodyOf(entry) } : {}),
  ...(entry.kind === UiKind.Module && module !== null ? { panel: () => moduleBody(entry, module, id) } : {}),
  menu: () => <OptionsEntry entry={entry} id={id} />,
  render: (_ctx, position) => <NavEntry entry={entry} id={id} position={position} />,
});

/** A command in the palette: one row that runs its action in the session the person has open. */
function PaletteCommand({ entry, ctx }: { entry: CommandEntry; ctx: PaletteSlotContext }) {
  const { run, confirm } = useManifestActions({ sessionId: useResolvedSession() });
  const Icon = iconFor(entry.icon);
  return (
    <>
      <CommandItem value={entry.title} data-ui-command={entry.title} onSelect={() => ctx.run(() => run(entry.action))}>
        <Icon />
        {entry.title}
        {entry.shortcut === undefined ? null : <CommandShortcut>{entry.shortcut}</CommandShortcut>}
      </CommandItem>
      {confirm}
    </>
  );
}

const paletteItem = (entry: CommandEntry, id: string): Contribution<typeof UiSlot.PaletteItem> => ({
  ...placement(entry),
  slot: UiSlot.PaletteItem,
  id,
  order: entry.order,
  label: entry.title,
  render: (ctx) => <PaletteCommand entry={entry} ctx={ctx} />,
});

const common = <S extends UiSlot>(slot: S, entry: Entry, id: string): Omit<Contribution<S>, "render"> => ({ ...placement(entry), slot, id, order: entry.order }) as Omit<Contribution<S>, "render">;

/** A panel's own section, as the side surfaces draw it: its title and its blocks. */
function SurfacePanel({ entry, given }: { entry: PanelEntry; given: Bindings }) {
  return (
    <section data-ui-surface={entry.title} className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">{bind(entry.title, given)}</h2>
      <PanelBody blocks={entry.blocks} given={given} />
    </section>
  );
}

/** A module entry as the contribution of the slot it names (the slots that take the kind), or null. */
function buildModule(entry: ModuleEntry, id: string, module: ModuleView): AnyContribution | null {
  const body = moduleBody(entry, module, id);
  switch (entry.slot) {
    case UiSlot.AppNavItem:
      return navItem(entry, id, module) as unknown as AnyContribution;
    case UiSlot.SettingsTab:
      return { ...common(entry.slot, entry, id), label: entry.title, panel: () => body, render: () => body } as unknown as AnyContribution;
    case UiSlot.AppSidebarRight:
    case UiSlot.AppPane:
    case UiSlot.ChatComposer:
    case UiSlot.ChatAside:
      return { ...common(entry.slot, entry, id), label: entry.title, render: () => body } as unknown as AnyContribution;
    case UiSlot.AppFloating:
      return {
        ...common(entry.slot, entry, id),
        label: entry.title,
        ...(entry.defaultPosition === undefined ? {} : { defaultPosition: entry.defaultPosition }),
        ...(entry.width === undefined ? {} : { width: entry.width }),
        render: () => body,
      } as unknown as AnyContribution;
    default:
      return null;
  }
}

/** One entry as the contribution of the slot it names, or null when that slot does not take this kind. */
function build(entry: Entry, id: string, module: ModuleView | null): AnyContribution | null {
  if (entry.kind === UiKind.Module) {
    return module === null ? null : buildModule(entry, id, module);
  }
  switch (entry.slot) {
    case UiSlot.AppNavItem:
      return entry.kind === UiKind.Link || entry.kind === UiKind.Panel || entry.kind === UiKind.Screen || entry.kind === UiKind.Command ? (navItem(entry, id, null) as unknown as AnyContribution) : null;
    case UiSlot.PaletteItem:
      return entry.kind === UiKind.Command ? (paletteItem(entry, id) as unknown as AnyContribution) : null;
    case UiSlot.TurnAssistantActions:
    case UiSlot.TurnUserActions:
    case UiSlot.ChatHeaderActions: {
      if (entry.kind === UiKind.Button) {
        return { ...common(entry.slot, entry, id), render: (ctx: AnyContext) => <ManifestButton entry={entry} ctx={ctx} /> } as unknown as AnyContribution;
      }
      return entry.kind === UiKind.Badge && entry.slot === UiSlot.ChatHeaderActions ? ({ ...common(entry.slot, entry, id), render: () => <ManifestBadge entry={entry} /> } as unknown as AnyContribution) : null;
    }
    case UiSlot.TurnPartTool: {
      const block = entry as BlockEntry;
      return { ...common(entry.slot, entry, id), render: (ctx: AnyContext) => <BlockView block={block} given={bindingsOf(ctx)} /> } as unknown as AnyContribution;
    }
    case UiSlot.ChatThreadBefore:
    case UiSlot.ChatThreadAfter:
    case UiSlot.ChatThreadEmpty:
    case UiSlot.TurnBefore:
    case UiSlot.TurnAfter:
    case UiSlot.TurnUserMessageBefore:
    case UiSlot.TurnUserMessageAfter:
    case UiSlot.TurnAssistantMessageBefore:
    case UiSlot.TurnAssistantMessageAfter:
    case UiSlot.TurnPanel:
    case UiSlot.TurnHistory:
    case UiSlot.TurnPartReasoning:
    case UiSlot.ChatComposerContextMenu:
      return { ...common(entry.slot, entry, id), render: (ctx: AnyContext) => <NoteEntry entry={entry} ctx={ctx} /> } as unknown as AnyContribution;
    case UiSlot.ChatAside:
      return entry.kind === UiKind.Panel ? ({ ...common(entry.slot, entry, id), render: () => <AsideEntry entry={entry} /> } as unknown as AnyContribution) : null;
    case UiSlot.TurnStateBadge:
      return entry.kind === UiKind.Badge ? ({ ...common(entry.slot, entry, id), render: () => <ManifestBadge entry={entry} /> } as unknown as AnyContribution) : null;
    case UiSlot.SettingsTab:
      return entry.kind === UiKind.Panel || entry.kind === UiKind.Screen
        ? ({ ...common(entry.slot, entry, id), label: entry.title, panel: () => bodyOf(entry), render: () => bodyOf(entry) } as unknown as AnyContribution)
        : null;
    // the right column (another surface hosts it), the floating layer (it places and drags the window) and the composer's replacement
    case UiSlot.AppSidebarRight:
    case UiSlot.ChatComposer:
      return entry.kind === UiKind.Panel
        ? ({ ...common(entry.slot, entry, id), label: entry.title, render: (ctx: AnyContext) => <SurfacePanel entry={entry} given={bindingsOf(ctx)} /> } as unknown as AnyContribution)
        : null;
    case UiSlot.AppPane:
      return entry.kind === UiKind.Panel ? ({ ...common(entry.slot, entry, id), label: entry.title, render: () => <PanelBody blocks={entry.blocks} given={{}} /> } as unknown as AnyContribution) : null;
    case UiSlot.AppFloating:
      return entry.kind === UiKind.Panel
        ? ({
            ...common(entry.slot, entry, id),
            label: entry.title,
            ...(entry.defaultPosition === undefined ? {} : { defaultPosition: entry.defaultPosition }),
            ...(entry.width === undefined ? {} : { width: entry.width }),
            render: (ctx: AnyContext) => <PanelBody blocks={entry.blocks} given={bindingsOf(ctx)} />,
          } as unknown as AnyContribution)
        : null;
    default:
      return null;
  }
}

/**
 * A view as its contributions: one, or two for a command in the nav (the same record is also a palette item, under the id `<id>.palette`).
 * Empty (with a warning) when this app cannot show it. Never throws.
 */
export function contributionsOf(view: UiView): readonly AnyContribution[] {
  const entry = readEntry(view.entry);
  if (entry === null || !/^[a-z0-9_-]+\/[a-z0-9_.-]+$/.test(view.id)) {
    return [];
  }
  const main = build(entry, view.id, readModuleView(view.module));
  if (main === null) {
    return [];
  }
  return entry.kind === UiKind.Command && entry.slot === UiSlot.AppNavItem ? [main, paletteItem(entry, `${view.id}.palette`) as unknown as AnyContribution] : [main];
}

/** The first (the nav or the slot's own) contribution of a view, or null. */
export const contributionOf = (view: UiView): AnyContribution | null => contributionsOf(view)[0] ?? null;
