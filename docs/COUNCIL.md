# Council

Use `/council` in an open chat or from **New session** to open setup. Text after the command prefills the **Question** field. Choose a preset and member count, and paste any messages or notes you want to share into **Context**. Council gets the question and the context you supply. **Send to Council** creates the chat if needed and starts the run in the background. You can continue chatting and use **Stop Council** to cancel the run.

**Starting Council** appears in the transcript as an expandable tool row with the submitted input. If an agent member needs clarification, **Question from Council** appears in the transcript. Use **Reply to Council** to send the answer to that member while the main chat stays available. The chair's **Message from Council** arrives in the same chat with **View run**. Open it to see each member's reply, status, and child session when the member is an agent.

## Presets

| Preset | Members | Answer |
| --- | --- | --- |
| Ask | Models with different roles | Direct answer and dissent |
| Plan | Models with planning roles | Plan, tradeoffs, and open risks |
| Code Plan | Read-only agents | Implementation plan with file references |
| Code Review | Read-only agents | Deduplicated findings ranked by severity |

Choose a chair model and an ordered roster in **Settings → Council**. A run uses the first N members in its preset. Selection in the composer applies to that run. Each run saves its question, supplied context, and preset.

Agent members use an existing authorized workspace and the internal harness. They can read files, use glob and grep, and ask the person for clarification. Model members make tool-free calls through the host catalogue. The chair sees role labels and replies. The run details show member identities and reported costs.

The chair starts after the members settle or the deadline expires. If too few members reply, Council shows the failure and saves any replies. If the chair fails, retry it with the saved replies. If the answer is ready but hasn't reached the chat, use **Send answer** in the run details. Stopping a chat turn leaves Council running.

The desktop configuration enables `council`. The host checks `invoke_models` and `spawn_delegates` for the bundled plugin. The plugin stores presets in user scope and runs in session scope through plugin data. Chat delivery uses the normal turn queue and the run ID for deduplication.
