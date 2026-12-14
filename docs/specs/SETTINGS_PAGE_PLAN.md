# The settings page: its own sidebar, the whole page for an option, grouped rows

Status: phases 1 and 2 built; phase 3 pending (14 Dec 2026). Built: `RouteDef.sidebar` (the shell draws the route's sidebar in place of the session sidebar), `SettingsSidebar` with the Back link, the address `?tab=` as the selected option, the page header and scrolling column, and `features/settings/Group.tsx` (`SettingsCategory`, `SettingsGroup`, `SettingsRow`, `SettingsFact`) with `SettingsSections`, Host, Files and embedding and Experimental over it; tests in `tests/app/SettingsGroup.test.tsx`, `tests/app/SettingsNav.test.ts` and the settings scenarios of `tests/app/ScreensUi.tsx`. Phase 3 is a PENDING GATE not run by the swarm (native WebView2 proof): build the desktop app and drive it through WebView2, with screenshots of the sidebar and each kind of page, the back button and a saved setting.

## 1. What the user asked for

- Settings is **its own page**: a sidebar of the options, and the whole area beside it for the chosen option.
- The sidebar's top has a **back button** that returns to the sessions.
- Settings of one category are **joined into a group**, laid out like Apple's settings, with the tokens the app already has:

```
<category title>   <description, lighter than the title>
┌────────────────────────────────────────────────────┐
│ <item label>                         <item inputs> │
├────────────────────────────────────────────────────┤
│ <item label>                         <item inputs> │
└────────────────────────────────────────────────────┘
```

## 2. What exists

_This section is the state before phases 1 and 2._

| Piece | Today |
|---|---|
| The route | `/settings`, a padded route in the shell; the screen draws a `Tabs` strip across the top (Host, Sessions, Skills, MCP servers, Tools, Plugins, Folders, Files and embedding, Experimental, plus the tabs plugins add with `settings.tab`) |
| The shell | One sidebar for every route: search and new session on top, the session list, the icon bar (`SidebarFrame`) |
| The tab | A `useState` kept in step with `?tab=` in the address (`/doctor` and `/explain` land on Host and scroll to a section) |
| A form | `SettingsSections` (the Sessions tab and the session settings dialog share it): a bordered `Section` of `Field`s, each its own layout (label over input, a switch beside a title, a number with a unit) |
| A collection | Skills, MCP servers, Tools, Plugins, Folders share `CollectionToolbar` (title, search, view, refresh, add, filters) and `ScrollPages` |

## 3. Design

### 3.1 The page and its sidebar

- A route may name its own **sidebar** (`RouteDef.sidebar`): the shell draws it in place of the session sidebar. Settings names `SettingsSidebar`; every other route is as before. Under 768 px the sidebar is still the sheet the menu button opens.
- `SettingsSidebar`: **back** at the top (a link to `/sessions`, labelled "Back to sessions"), then the options in groups (General: Host, Sessions; Agent: Skills, MCP servers, Tools, Plugins, Folders; Data: Files and embedding; This app: Experimental; Extensions: what plugins add). The bar that holds the screens' icons is not there: Back is the way out.
- The selected option is the **address** (`/settings?tab=<id>`), so the sidebar and the page agree without shared state, a link opens an option and Back in the browser steps through them. The sidebar's items keep `role="tab"` in a vertical `tablist` and the page is the `tabpanel`, so what a screen reader and the tests find is unchanged.
- The page is `fullBleed`: a header with the option's title, and a scroll area with a readable column (`max-w-3xl`, collections use the whole width).
- What a token may not read is not shown: the operator options are left out of the sidebar, as the tabs were.

### 3.2 The grouped rows

Three small components (`features/settings/Group.tsx`), no new tokens: `bg-card`, `border`, `text-muted-foreground`, `rounded-xl`, `divide-y`.

- `SettingsCategory { title, description?, children }`: the title, the lighter description under it, then the group.
- `SettingsGroup`: the joined box; its rows are separated by a line.
- `SettingsRow { label, description?, source?, control, below? }`: the label (and its help and, where there is one, where the value comes from) at the left; the control at the right; `below` for a row's wide content (the labels choice, an error). Under a narrow width the control wraps beneath.

They replace the bordered `Section` and the per-field layouts of `SettingsSections` (so the session settings dialog gets the same look), and the facts of Host, the flags of Experimental and the facts of Files and embedding. A control keeps its `aria-label`, so nothing a test or a screen reader finds changes.

### 3.3 What stays

The five collection tabs keep their toolbar and scroll; they gain the page header and the wide column only.

## 4. Phases

1. **Page and sidebar.** `RouteDef.sidebar`, `SettingsSidebar`, the address as the tab, the page header and scroll; tests for the sidebar (back, groups, selection, operator-only, plugin tabs).
2. **Grouped rows.** `Group.tsx`; `SettingsSections` over it; Host, Experimental and Files and embedding over it; tests.
3. **Check in the real app.** The desktop app built and driven through WebView2: screenshots of the sidebar and each kind of page, the back button, a saved setting.

## 5. Risks

- `SettingsSections` is shared with the session dialog: its look changes there too (narrower: rows wrap). The tests that find a control by its label are the guard.
- `getByRole("tab")` stays true for the sidebar items; a test that clicked a tab clicks the same item.
- The sidebar of a route is a new seam of the shell: only Settings uses it.
