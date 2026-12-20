# Council

Use `/council` in an open chat or from **New session** to open the Council board above the composer. Add or remove up to six member columns and configure the chair in the bottom row. On each card choose a model or a catalog agent, a system prompt, and skills. The board starts with your saved **Ask** defaults.

Open **Skills** to search and change the card's selections without expanding the board. The **System prompt** menu opens a modal where you can write a prompt or copy an existing prompt into the editor. **Save prompt** applies it to that card for the current run.

Write your question in the chat composer. Text following `/council` stays in the draft. Use `$` to select skills and `@` to select workspace files or folders for Council. **Send to Council** submits the draft and its selected references, creates the chat if needed, and starts the run in the background. You can keep chatting and use **Stop Council** to cancel the run.

**Starting Council** appears in the transcript as an expandable tool row with the submitted input. If an agent member needs clarification, **Question from Council** appears in the transcript. Use **Reply to Council** to send the answer to that member while the main chat stays available. Expand **Message from Council** to read the chair's answer. Open **Member replies** to scroll across the individual replies, each in its own scrollable column. The split-pane button opens the available member sessions beside the chat. **View run** shows the full run details.

## Presets

| Preset | Members | Answer |
| --- | --- | --- |
| Ask | Models with different roles | Direct answer and dissent |
| Plan | Models with planning roles | Plan, tradeoffs, and open risks |
| Code Plan | Read-only agents | Implementation plan with file references |
| Code Review | Read-only agents | Deduplicated findings ranked by severity |

Choose a chair model and an ordered roster in **Settings → Council**. Edits to the board apply to the current run. Each run saves its question, resolved context, and roster.

Cards with tools and catalog agents run in the internal harness with a confined workspace. Council tools are file read, glob, and grep. Members in child sessions can ask for clarification. A model card with no tools uses a completion through the host catalogue. The chair sees role labels and replies. Run details show identities, child sessions, and reported costs.

The chair starts after the members settle or the deadline expires. If too few members reply, Council shows the failure and saves any replies. If the chair fails, retry it with the saved replies. If the answer is ready but hasn't reached the chat, use **Send answer** in the run details. Stopping a chat turn leaves Council running.

The desktop configuration enables `council`. The host checks `invoke_models` and `spawn_delegates` for the bundled plugin. The plugin stores presets in user scope and runs in session scope through plugin data. Chat delivery uses the normal turn queue and the run ID for deduplication.
