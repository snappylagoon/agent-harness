# Council

## Council sessions

Choose **Council** from the **New session** dropdown or on the new-session screen. A new Council starts with the members, chair, and count set by the **Ask** default in Settings. The built-in default has three Assistant members and an Assistant chair. Use each card's header to pick **Custom** or an existing agent. Use the model picker to choose a harness, model, and reasoning level for each member and the chair. Use **System prompt** to add instructions to any member or chair. Catalog agents keep their saved instructions alongside the Council prompt. Use **Agent prompt** or **Default prompt** to clear the Council prompt. Use **Skills** to add skills for any member or chair, including existing agents. Every member and the chair can inherit an agent’s personality, choose another, or choose **No personality**. Existing agents use their saved instructions and skills, with optional harness, model, and reasoning overrides. Write the first message in the composer, then select **Send to Council** to save the members and start the session.

Use **Presets** in the Council header to save the members and chair together under one name. Loading a preset replaces the board. Saved presets are available in Council sessions for your account. The built-in Code Plan and Code Review presets use Assistant for each member with distinct roles.

A Council chat uses the selected chair as its lead agent. Each message starts one child session per member with the question, recent Council messages, and the selected skills and workspace references. After the members settle, the chair synthesizes their reports in the same chat turn. The chair’s answer is visible in the transcript. Expand **Message from Council** to see individual replies. Use **Council members** and **Save members** to edit the configuration for subsequent turns. Changing the defaults only affects new Councils. You can stop the current turn or queue a follow-up while Council works.

Members are as generic as the Assistant agent. They use the Assistant tools, can change files and ask the council session for approval when a tool needs it. Set `readOnly` (default false, on the roster or on one member) to restrict members to the read tools `file_read`, `glob`, `grep`, `skills` and `issue_read`. Old rosters and presets without `readOnly` now mean writable. Task Board mutations and review submissions stay in the regular Task Board workflow.

When automatic naming is enabled, Council chats use the first message to set an initial title before members respond. This title is saved even if the run fails. Council children inherit the regular sub-agent step budget, which is unlimited by default.

Members using the internal harness can read, glob, and search their workspace and registered project repositories. Use an absolute path for repositories outside the workspace. Council validates native models and explicit reasoning levels against the host’s refreshed harness discovery before creating a child turn. An unavailable model or an unadvertised reasoning level is refused. Installed (native) harnesses run their selected agents with their own tool and approval settings, so `readOnly` cannot restrict them; the settings say so when such a member is selected. The roster editor (composer and preset settings) has a Council read only checkbox and a Council isolation selector, and each member card can override both (Council default, read only or can change files, worktree or shared). The per-member read only control is disabled for a member that uses an installed harness.

Members using the internal harness can ask for clarification with the standard question tool. **Question from Council** shows the asking model when available. Choose an option or enter an answer in the question panel above the composer, then select **Send answers**. If several members ask, the panel shows the oldest pending question first.

The chat shows the model, reported token count, finish time, and duration beneath the chair's answer and each member reply when those details are available. The Council total adds the reported tokens from members and the chair and shows elapsed time from the start of the run through the chair's answer.

## The join

Each Council turn keeps one join record (collection `runs`, session scope; the run id is the join id). The host reads the roster from the session once, when the turn starts, and the join keeps a snapshot of it. A regenerate or a new message reads the saved roster again.

| Phase | Meaning |
| --- | --- |
| `fanning_out` | The members are being started, one child session each. |
| `waiting` | The join waits for the member sessions. |
| `handed_over` | Enough members replied (`minimumReplies`). The chair, the lead agent of the Council session, gets the reports as the `council` note and answers in the same turn. |
| `failed` | Every member settled and too few replied. The turn shows the error and the replies stay in the record. |
| `canceled` | The chat turn was stopped. Pending members are stopped and marked `canceled`. |

The status of a member (`pending`, `completed`, `failed`, `timed_out`, `canceled`) comes from the turn state of its own child session, which the join records as `members[].sessionId`. When a member session runs a new turn (regenerate or retry), that member is `pending` again and the join waits for it, also after `failed`. Events carry the id of the chair turn; an event of an older turn is ignored. `wrapUpSeconds` is the join deadline: when it passes, the members are told to write up their findings, and they are not stopped. Old stored runs (with a `state`) stay readable: they are shown as a join (queued as `fanning_out`, deliberating as `waiting`, synthesizing and completed as `handed_over`) and are never rewritten.

## Open a Council with /council

`/council` and **New session > Council** open a new Council session. There is no background mode and no separate chair session. The chair is the lead agent of the Council session. The members are its child sessions.

The Council board shows above the composer. Add or remove up to six member columns and configure the chair in the bottom row. Use each header to choose **Custom** or an existing agent. The board starts with the same **Ask** defaults used in new Council chats.

Open **Skills** to search and change the card's selections without expanding the board. The **System prompt** menu opens a modal where you can write a prompt or copy an existing prompt into the editor. **Save prompt** applies the text to that card, and saving a preset keeps a copy of the text. Use **Guidance** to set instructions shared by all members and the chair. Answer instructions apply to the chair only.

Write your question in the composer. Text following `/council` stays in the draft. Use `$` to select skills and `@` to select workspace files or folders for Council. **Send to Council** saves the roster, creates the Council session, and sends the draft with its selected references as the first message. The chair answers in the same turn after the members settle. Use **Stop Council** to cancel the turn.

The submitted message appears in a regular user bubble, followed by the same child-session group card as a sub-agent group: one row per member session with its live state, a header that toggles the whole group, and an open-all-beside button. Under the group, a join summary shows the phase, the replies against the quorum, the wrap-up time, whether the run is read only or shares one workspace (a warning), and the files each member changed. A member can ask a question through the composer while the main chat stays available. The chair’s answer stays visible. Expand **Message from Council** to scroll across the individual replies, each in its own scrollable column. The split-pane button opens the available member sessions beside the chat. **View run** shows the full run details.

## Isolation

A writable member (not read only) works in its own git worktree by default, so members do not overwrite each other. The roster option `isolation` is `worktree` (default) or `shared`. A member can override the roster value. A member in `shared` mode, or a member of a session without a git project, uses the session workspace, and its reply carries a warning. A member reply lists the `changedFiles` of its worktree. The chair sees them as `changed_files` in each report and merges the changes it wants during its turn. Council removes the member worktrees after the chair turn ends, also when the run is canceled or fails. Runs and rosters stored before this option read as `worktree`.

## Presets

| Preset | Members | Answer |
| --- | --- | --- |
| Ask | Assistants with distinct personalities | Direct answer and dissent |
| Plan | Members with planning personalities | Plan, tradeoffs, and open risks |
| Code Plan | Agents with `readOnly` set | Implementation plan with file references |
| Code Review | Agents with `readOnly` set | Deduplicated findings ranked by severity |

In **Settings → AI → Council**, use the same scrollable member cards as the composer to configure preset defaults. Drag the handle on each card to reorder members, or focus the handle and use the Left and Right arrow keys. While you drag, a preview follows the pointer and a line marks the drop position. Choose the default count, chair model, chair prompt, and chair skills, then select **Save defaults**. Edits in the composer apply to the current run. Each join record saves its question, resolved context, and member configuration.

Council members run as inspectable child sessions, including custom cards that only select a model. Members use the Assistant tools, or only the read tools when `readOnly` is set. The chair sees member roles and replies. Run details show identities, child sessions, and reported costs.

The chair starts after the members settle. Council uses the normal limits of the chat and child sessions, which have unlimited steps and time by default. In a Council chat, **Starting Chair Synthesis** shows the synthesis time and opens the chair’s work in the same turn as your message. Reads of member messages are grouped inside that work. When expanded, **Message from Council** shows the individual replies directly above the chair’s answer. If too few members reply, Council shows the failure and saves any replies. To try again, regenerate the turn or send a new message. Stopping a Council chat turn also stops its members and marks the join `canceled`.

The desktop configuration enables `council`. The host checks `invoke_models` and `spawn_delegates` for the bundled plugin. The plugin stores presets in user scope and rosters and runs in session scope through plugin data. The chair answer uses the normal turn queue.

## Old data

Old stored runs (with a `state`, or `mode` set to `background`) stay readable. They render only: the app shows them as a join and never rewrites them. There is no retry or delivery for them.

Behaviour change: old rosters and presets without `readOnly` now have writable members. Before, every member was read only. Set `readOnly` on the roster or on a member to restore the old limit. Old rosters without `isolation` read as `worktree`.
