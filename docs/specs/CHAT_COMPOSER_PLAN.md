# The chat composer: send, stop, queue, steer, menus and commands

Status: proposed (3 Dec 2026), phases 1 to 7 built. Phase 7 (`/compact`, `/export`, the automatic title now with `/rename` and no argument, and the `$skill` mention expansion) added three methods (`sessions.compact`, `sessions.export`, `sessions.retitle`: now 101 methods, 90 REST); how it works is in [../COMMANDS.md](../COMMANDS.md) ("Skill mentions"), [../AGENT_SESSIONS.md](../AGENT_SESSIONS.md) ("Compacting now", "Titling now") and [../HOST.md](../HOST.md) ("Exporting a session"). The mention expansion appends the skill block after the typed text (the `$$name` escape is sent as typed, not unescaped), and an on-demand compaction covers everything the model is shown. Phase 4 (the commands engine: the `commands` registry, `plugin-commands`, `commands.list` and `commands.run`, `skills.list`, `tools.list`, `plugins.list`, the message gate, the settings) is described in [../COMMANDS.md](../COMMANDS.md). Phase 5 (the `/` and `$` pickers, the command runner, the client actions, the "+" menu's four lists) is described in [../APP.md](../APP.md); the Sessions editor's UI for `commands.enabled` and `commands.disabled` was left out. The sub-agent menu (phase 6) is built, see docs/APP.md: `sessions.children` items gained the child's state (`turn_state`, `turn_count`, `total_tokens`, `cost_usd`, `started_at`, `ended_at`, `child_count`, `pending_approvals`), so no method was added (still 98 methods, 87 REST). Changes from the plan: the prompt example `/explain` is `/explain-file` (the built-in client command `/explain <key>` has the name), the error `command_not_expandable` is added for an action typed in a message. Questions that block a start are in the last section.

The plan covers what the user asked for on 3 Dec 2026: the composer's send, stop and queue buttons; Enter and Shift+Enter; a queue whose messages can be steered, edited and deleted (with a state machine for each); a "+" menu; skills, commands, tools and plugins menus with keyboard triggers; a sub-agent graph menu; and a plug-and-play list of slash commands built on the kernel's plugin system (cordis).

Facts below come from the code on `main` (`32f1100`). Where a fact was not checked, it says **to verify**.

## 1. What exists

| Piece | Today |
|---|---|
| Composer (`apps/agent-harness-app/src/features/chat/Composer.tsx`) | Textarea, paperclip (file picker), Model Selector, context meter, a text "Send" button, drag and drop. Ctrl+Enter or Cmd+Enter sends. While a turn runs the textarea is editable and Send is disabled |
| Stop | `turns.cancel` exists. The app offers Cancel only on the last running turn's card (`TurnCard`). The composer has no stop button |
| Queue | The engine queues: a message sent while the session is busy is kept in order (`SessionRequest`, `services/SessionQueue.ts`, `QueueDrain.ts`), `queue.maxDepth` 20, `queue.ttlSeconds` a day, `queue.coalesce` merges waiting messages into one turn. Protocol: `turns.start` (returns `queued`), `turns.steer`, `turns.queue.list`, `turns.queue.withdraw`, feed event `request.queued`. **The app uses none of these.** |
| Request states | `queued`, `applied`, `coalesced`, `withdrawn`, `expired`, `dropped`. Kinds: `message`, `steer`, `answer`. Dispositions: `next_turn`, `inject`, `redirect` |
| Steer | `turns.steer` injects a message before the turn's next model call, or redirects it. Refused with `not_running`, `not_steerable` (a harness that does not take steers: `takesSteers`), `not_a_steer`. A steer that finds no turn running becomes a message |
| Skills | Engine: the `skills` kernel registry, `plugin-skills/Directory` (SKILL.md folders, hot reload), the `skills` tool, inline skills (the `workspace` skill). **No protocol method lists them** |
| Commands | **None.** The prompt-expansion hook reserves a `command` kind and says "no slash commands" |
| Tools, plugins | Engine: `tools` registry, plugin rows. `config.describe` returns host facts and seams only. **No method lists tools or plugins** |
| Sub-agents | `sessions.children` and a plain tree in the session settings dialog (Details). No live graph |
| UI parts | shadcn Dropdown Menu with submenus, Popover, Command (cmdk), Tooltip. **No Kbd component, no right-click Context Menu** (`bunx shadcn@latest add kbd context-menu`) |
| Shortcuts in use | Ctrl+K command palette, Ctrl+B sidebar, Ctrl+1..4 in the model selector (while it is open) |

## 2. The composer

### 2.1 Buttons

All three live at the right of the footer, in this order: **queue, then send or stop**.

| Control | Icon | Looks | Does |
|---|---|---|---|
| Send | `ArrowUp` | round, primary | sends the draft as a new turn (idle session) |
| Stop | filled square | round, **red** (destructive), filled square in the middle | `turns.cancel` of the running turn. Replaces Send while a turn runs |
| Queue | `ArrowUpRight` | round, secondary | queues the draft behind the running turn. Appears **only** when a turn runs and the draft is not empty, **to the left of Stop** |
| Stop on the streaming message | same square, small | on the message that is streaming | same `turns.cancel`. Stays as it is today, restyled to match |

Visibility matrix:

| Session | Draft | Shown |
|---|---|---|
| idle | empty | Send (disabled) |
| idle | text | Send |
| running | empty | Stop |
| running | text | Queue, Stop |
| editing a queued message | any | Save (arrow up), Cancel edit (X); Stop stays |

### 2.2 Keys

- **Enter**: idle session sends. Running session queues. Empty draft: nothing.
- **Shift+Enter**: new line.
- **Ctrl or Cmd+Enter**: kept as an alias of Enter, so existing habit works.
- Enter during IME composition (`event.isComposing`) never sends.
- While editing a queued message: Enter saves the edit, Esc cancels it.
- **`/`** at the start of the message opens the commands picker.
- **`$`** at the start of a word, or **Ctrl+Shift+K** anywhere, opens the skills picker. (Both triggers open the same picker. The user chose to have both.)
- Ctrl+K stays the app palette.

`$` is also a normal character ("$5"): the picker opens only when `$` begins a word and is followed by a letter, and closes on space or Esc, leaving the text as typed.

### 2.3 Composer state machine

States: `Idle`, `Drafting`, `Sending`, `Running`, `RunningDrafting`, `Queueing`, `Editing(requestId)`.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Drafting: type
    Drafting --> Idle: clear
    Drafting --> Sending: Enter / Send
    Sending --> Running: turn started (the server says running)
    Sending --> Drafting: failed (text and files are given back)
    Idle --> Running: a turn starts (this or another client)
    Running --> RunningDrafting: type
    RunningDrafting --> Running: clear
    RunningDrafting --> Queueing: Enter / Queue
    Queueing --> Running: queued (draft cleared)
    Queueing --> RunningDrafting: failed (queue_full, not_running: give back)
    Running --> Idle: the turn ends and nothing queued
    Running --> Running: the turn ends and the queue drains (next turn starts)
    Running --> Idle: Stop
    Idle --> Editing: Edit on a queued message (queue locked)
    Running --> Editing: Edit on a queued message (queue locked)
    Editing --> Running: Save or Cancel (draft restored)
```

Two rules keep it safe:
1. **A draft is never lost.** Entering `Editing` stashes the draft (text and chips) and `Save` or `Cancel` restores it.
2. **A turn that ends while the draft is non-empty** moves `RunningDrafting` to `Drafting`, and the button turns back into Send. The message is not sent by itself.

A race: Enter pressed in `RunningDrafting` just as the turn ends. The server decides: `turns.start` answers `queued: false` (it started a turn) or `queued: true`. The UI follows the answer and never guesses.

## 3. The queue

### 3.1 What a person sees

A **Queue (n)** button appears above the composer when something waits. It opens a popover with two groups:

- **Steering** (applied at the turn's next step): requests of kind `steer`, state `queued`.
- **Queued** (next turns): requests of kind `message`, state `queued`.

Each item shows a two-line preview and, **to the right of the preview**, three icon buttons with tooltips: **Steer** (`CornerUpRight`), **Edit** (`Pencil`), **Delete** (`Trash2`). Steering items have only Edit (until applied) and Delete.

### 3.2 State machine of one queued message

Engine states stay as they are (`queued`, `applied`, `coalesced`, `withdrawn`, `expired`, `dropped`). The UI adds three client states: `Locked` (another item is being edited), `Editing`, `Promoting`.

```mermaid
stateDiagram-v2
    [*] --> Queued: queue (turns.start while busy)
    Queued --> Applied: the queue drains (a turn starts with it)
    Queued --> Coalesced: drained with a later one (queue.coalesce)
    Queued --> Withdrawn: Delete
    Queued --> Expired: ttl
    Queued --> Promoting: Steer
    Promoting --> Steering: promoted (now a steer request, queued)
    Promoting --> Queued: refused (not_steerable)
    Promoting --> Applied: the turn ended first, so it drained as a message
    Steering --> Applied: injected before the next model call
    Steering --> Dropped: the turn ended first (the steer becomes a message: see 3.4)
    Queued --> Editing: Edit (takes the edit lease)
    Editing --> Queued: Save (text replaced, same place, same id)
    Editing --> Queued: Cancel, lease expired
    Queued --> Locked: another item is Editing
    Locked --> Queued: that edit ended
```

**Steer** leaves the Queued group and enters the Steering group. It must be **one atomic engine step** (a new method `turns.queue.promote`): withdraw the message and create the steer in one transaction. Doing it as two client calls can lose or duplicate the message if the app dies in between.

### 3.3 Editing and the lock

The user's rule: while one queued message is being edited, **the queue is locked** until that edit is saved or cancelled. The edit happens **in the composer**.

- **Client lock**: every other item's Steer, Edit and Delete are disabled, and the popover says "Queue locked while you edit".
- **Engine lock (needed)**: if the running turn ends during the edit, `QueueDrain` would start the next queued message, possibly the one being edited. So the session's queue must **hold**: no drain while an edit lease exists. A lease has an id and a time limit (about 2 minutes), renewed while the composer is focused, so a crashed client cannot freeze the queue.
- New methods: `turns.queue.edit.begin` (takes the lease), `turns.queue.edit.commit` (text, lease id, replaces the text in place), `turns.queue.edit.cancel`. The row keeps its id, position and idempotency; it gets `edited_at`.
- A queue held while the session is idle (the turn ended mid-edit) shows "Paused while you edit" and drains right after Save or Cancel.
- **Another client** sees the lock through a feed event (`request.edit_started` and `request.edit_ended`, **to design**) and shows the same locked state.
- Out of scope for the first version: changing the attachments of a queued message (edit changes text only).

### 3.4 Edge cases to test

- Steer on a harness that does not take steers (`not_steerable`): the item returns to Queued with a toast.
- The turn ends while a Steer is in flight: the message simply drains as a turn.
- Delete while the drain starts: the engine's conditional update decides, the UI shows the answer.
- Queue full (`queue_full`): the draft stays in the composer and an alert says why.
- Edit while the item gets `expired`: Save fails with a clear message and the text is kept in the composer.
- Two clients editing the same session: the second `begin` is refused (`queue_locked`).

## 4. The menus

### 4.1 The "+" menu (the left button)

The paperclip becomes a **"+" popup menu trigger** (Dropdown Menu). Items, each with an icon:

| Item | Icon | Sub-menu | Keyboard hint |
|---|---|---|---|
| Attachments | `Paperclip` | Attach files…, View attachments (n) (opens the existing attachments dialog) | |
| Skills | `Sparkles` | the skills list with a search field | `$` and Ctrl+Shift+K |
| Commands | `SquareSlash` | the commands list, grouped by source | `/` |
| Tools | `Wrench` | read-only list (name, access, working folder) | |
| Plugins | `Plug` | read-only list of mounted plugins | |

Drag and drop onto the composer and the file picker keep working. The keyboard hints use a new Kbd component.

### 4.2 Other menus

- **Queue menu**: section 3.
- **Sub-agent graph menu**: a chip in the composer footer ("2 sub-agents") that appears only when the session has children. It opens a popover with the tree of the session's sub-agents: agent name, task, state badge (running, done, failed, waiting for approval), turn count, cost. Clicking one opens that child session. Data: `sessions.children` plus its state (it did not carry the child's turn state: the items now do, see the status line) and live updates from the feed. A real graph drawing is not needed for the first version: an indented tree with state is enough.

### 4.3 Inline pickers

`/` and `$` open a command-list popover anchored to the textarea (cmdk, filtered as you type): arrows move, Enter inserts or runs, Esc closes. A skill becomes a `$name` token in the draft. A command is run when the message is sent.

## 5. Commands on the plugin system

### 5.1 Concept

A **command** is something a person starts by name. It is never called by the model (unless a command opts in with `modelInvocable`, off by default). Three kinds:

| Kind | What it is | Example |
|---|---|---|
| `prompt` | a markdown file with front matter; the body is a template that expands into the message sent to the model | `/review`, `/explain` |
| `action` | host code that does something without a model call, with the caller's rights | `/rename`, `/archive` |
| `client` | the app does it (it opens a view or changes a view setting); the engine only lists it | `/theme`, `/settings` |

### 5.2 Registry and plugins (cordis)

The kernel already has typed registries with entries contributed by plugins (`models`, `providers`, `harnesses`, `tools`, `skills`, `prompts`; `packages/kernel/src/Entries.ts`). A plugin registers with `ctx.<registry>.register(id, entry, ctx)`, is mounted from a plugins row, is hot-reloaded with `watchFiles`, and its provenance (row, version) is recorded. Commands follow exactly that:

- New registry **`commands`** with `ICommandEntry extends IEntry`: `kind`, `description`, `arguments` (names, types, required, completion source), `requires` (the session action or scope), `access` (`read`, `write`, `admin`), `confirm` (the client asks "are you sure"), `handler` for actions or `template` for prompt commands.
- Plugins:
  - **`plugin-commands/Directory`**: reads command markdown files (same pattern as `skills-directory`: directories, prefix, hot reload, unmount removes them).
  - **`plugin-commands/Sessions`**, **`/Turns`**, **`/Memory`**, **`/Files`**, **`/Models`**, **`/Debug`**: the built-in commands, one plugin per domain, so a deployment can leave a domain out of its plugins file.
  - Any third-party plugin can register more with `ctx.commands.register`.
- **Folders**: a user folder in the app data (`<appData>/commands`) and, optionally, the session's working folder (`<workspace>/.commands`). A command from a **workspace** folder is untrusted content (it can hold prompt-injection text): it is off by default and enabled per session type, like workspace skills would be.
- **Names**: `/name`. A plugin may namespace (`/plugin:name`). A built-in cannot be shadowed by a file unless the file says `override: true`, and then the session shows a badge. A collision is listed, not silently resolved.
- **Enabled set**: `commands.enabled` and `commands.disabled` in the shared settings layer (session type and session), and the widening rule applies (a session cannot turn on what its type turned off, unless an operator).

### 5.3 Protocol

- `commands.list` {session_id?}: name, description, kind, arguments, source plugin, enabled, requires, confirm.
- `commands.run` {session_id, command, arguments}: resolves and executes. A `prompt` command returns the expanded text and starts the turn (or queues it, like a message). An `action` returns `{ ok, message, effects }`. A `client` command returns `{ client_action }` that the app performs.
- The same resolver is used by the message gate (`gateUserPrompt`) so `/name args` typed in the CLI or any client also works. The expansion is recorded with the existing prompt-expansion hook event (`kind: command`).
- Listing for the other menus: `skills.list`, `tools.list`, `plugins.list` (read-only; **to design** how much of a plugin row to show: never options that may hold secrets).
- Method count grows by about 12 (queue edit and promote: 4; commands: 2; lists: 3; sub-agent state if needed: 1; label of the queue lock event is a feed event, not a method).

### 5.4 Execution rules

- An action command runs with the **caller's** identity and the same access checks as the method it wraps. It never gains rights.
- `confirm: true` makes the app show a dialog (delete, archive, remove memory, change approvals).
- Arguments are validated against the entry's schema before anything runs. Unknown command: the text goes to the model unchanged (like a message that starts with a slash by accident) after a "Did you mean" hint, so a typo never silently runs something.
- Everything an action changes appears in the session trace like any other call.

## 6. Inventory of possible commands

Backing: **E** = a method already exists, **N** = needs new engine work.

**Sessions**

| Command | Kind | Does | Backing |
|---|---|---|---|
| `/new [model]` | client | new session on the landing, optionally with a model | E |
| `/rename [title]` | action | sets the title; with no argument, runs the automatic title now | E (`sessions.update`), N for "title now" |
| `/archive`, `/restore`, `/delete` | action, confirm | archive (state closed), restore, delete | E |
| `/branch` | action | branch the session from the last message | E (`branchFromMessage`) |
| `/regenerate`, `/retry` | action | regenerate the last answer, retry a failed turn | E |
| `/edit` | client | edit the last user message | E |
| `/resume <session>` | client | open another session | E |
| `/label key=value` | action | session labels | E |
| `/export` | action | transcript to the working folder as markdown | N |

**Turn control**

| Command | Kind | Does | Backing |
|---|---|---|---|
| `/stop` | action | cancel the running turn | E |
| `/queue` | client | open the queue menu | E |
| `/steer <text>` | action | steer the running turn | E |
| `/approve`, `/deny` | action | answer the oldest pending approval | E |
| `/compact` | action | summarise the history now | N (the engine summarises on its own trigger only) |
| `/context`, `/cost`, `/usage` | client | open the meter card, cost and usage | E |

**Model and settings**

| Command | Kind | Does | Backing |
|---|---|---|---|
| `/model <name>`, `/reasoning <level>` | action | set the session labels | E |
| `/settings` | client | open the session settings dialog | E |
| `/limits steps <n or off>` | action | session override of `budget.maxSteps` | E (session settings) |
| `/approvals <mode>` | action | session approval mode (narrowing only for non-operators) | E |

**Memory, files, search**

| Command | Kind | Does | Backing |
|---|---|---|---|
| `/remember <text>` | action | add a memory fact | E |
| `/forget <text>` | action, confirm | find and remove a fact | E (search then remove) |
| `/memory`, `/labels` | client | open the Memory screen or the labels manager | E |
| `/attach`, `/files` | client | file picker, attachments dialog | E |
| `/workspace`, `/pwd` | client | open or show the working folder | E (`sessions.workspace.get`) |
| `/search <q>` | client | history search | E |

**Sub-agents, tools, debug**

| Command | Kind | Does | Backing |
|---|---|---|---|
| `/agents` | client | open the sub-agent menu | E |
| `/delegate <task>` | prompt | asks the model to delegate the task to a sub-agent | E (prompt over the existing delegate tool) |
| `/skills`, `/tools`, `/plugins` | client | open those lists | N (the list methods) |
| `/trace` | client | open the last turn's trace | E |
| `/doctor`, `/explain <key>` | client | open Settings > Doctor or Explain | E |
| `/help [name]` | client | list commands | N (`commands.list`) |
| `/theme light, dark, system`, `/sidebar` | client | view settings | E |
| `/version` | client | app and engine versions | E |

**Prompt commands to ship as examples** (files, not code): `/review` (review the changes in the working folder), `/explain` (explain a file), `/summarize` (summarise a file or folder), `/commit-message` (draft one), `/test-plan`. They show the file format and are enabled by default.

## 7. Phases

Each phase is one agent in its own worktree, with the gates the repo uses (typecheck, guards, docs check, protocol generation check, targeted tests, three app test runs, build, screenshots).

| Phase | Content | Layers | Size |
|---|---|---|---|
| 1 | Send arrow, red stop square, Stop on the streaming message, Enter and Shift+Enter, the Queue button using the existing queue (`turns.start` queued), the composer state machine | app | small |
| 2 | Queue engine: `turns.queue.promote`, the edit lease (`begin`, `commit`, `cancel`) and the drain hold, lock events; then the Queue menu with Steer, Edit, Delete and the Editing composer mode | engine, protocol, SDK, app | medium to large |
| 3 | The "+" menu, the Kbd component, Attachments submenu | app | small |
| 4 | Commands: the `commands` registry, `plugin-commands/Directory` and the built-in domain plugins, `commands.list` and `commands.run`, `skills.list`, `tools.list`, `plugins.list`, the message gate, settings for enabled commands | kernel, engine, protocol, SDK, API, CLI | large |
| 5 | The inline `/` and `$` pickers, the Skills, Commands, Tools and Plugins submenus, the command runner in the composer | app | medium |
| 6 | Sub-agent graph menu (and the child state in `sessions.children` if missing) | engine, protocol, app | medium |
| 7 | The remaining commands of the inventory marked N (`/compact`, `/export`, title now), and `$skill` mention expansion | engine, protocol, SDK, API, CLI | medium (built) |

Order: 1 and 3 together, then 2, then 4, then 5, then 6, then 7. Phases 1 and 3 touch `Composer.tsx` only. Phases 2, 4 and 6 add protocol methods, so they must not run at the same time (the method counts, the generated schemas and about eight docs conflict).

## 8. Risks

- **Keyboard**: `$` appears in normal text (rules in 2.2). Ctrl+Shift+K opens the developer tools in some browsers; in the Tauri window it is free (to verify in the packaged build).
- **Untrusted command files**: prompt commands from a workspace folder can carry injected instructions. Off by default, per session type.
- **Queue lock and a held drain**: a bug here could freeze a session. The lease has a time limit, a hold never outlives it, and the queue list always shows why it is paused.
- **Steer support differs by harness** (`takesSteers`): the Steer button is hidden or disabled when the session's harness does not take steers (the session view must say so: **to verify**).
- **Attachments in queued messages** are not editable in the first version.
- **Command names collide** with skills (`/review` and `$review`): they are separate registries; a command may wrap a skill explicitly.

## 9. Questions for the review

1. **Skills triggers**: `$` or Ctrl+Shift+K for skills, `/` for commands. Confirm this reading ("both at the same time" means two ways to open the skills picker).
2. **Steer from the keyboard**: do you want a key for it while running (for example Ctrl+Enter to steer the draft right now)? The plan has Steer only on queued messages.
3. **Editing a queued message** changes the text only. Is it fine to leave its attachments for later?
4. **Workspace commands** (`<workspace>/.commands`): keep them off by default as proposed?
5. **`/compact`, `/export` and "title now"** need new engine work (phase 7). Keep them in this plan, or drop them?
6. **Phase order**: start with phases 1 and 3 together?
