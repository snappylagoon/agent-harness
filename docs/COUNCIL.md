# Council

Use `/council` in an open chat to convene a council about the current discussion. Add a focus after the command, or choose a preset and member count in the composer. Council runs in the background. You can continue chatting and use **Stop Council** to cancel the run.

The chair's answer arrives in the originating chat with **View run**. Open it to see each member's reply, status, and child session when the member is an agent. The result becomes part of the chat context for follow-up questions.

## Presets

| Preset | Members | Answer |
| --- | --- | --- |
| Ask | Models with different roles | Direct answer and dissent |
| Plan | Models with planning roles | Plan, tradeoffs, and open risks |
| Code Plan | Read-only agents | Implementation plan with file references |
| Code Review | Read-only agents | Deduplicated findings ranked by severity |

Choose a chair model and an ordered roster in **Settings → Council**. A run uses the first N members in its preset. Selection in the composer applies to that run. Each run saves its launch context and preset so later conversation and preset edits leave the brief intact.

Agent members use an existing authorized workspace and the internal harness. Their tool surface is limited to file reads, glob, and grep. Model members make tool-free calls through the host catalogue. The chair sees role labels and replies. The run details show member identities and reported costs.

The chair starts after the members settle or the deadline expires. If too few members reply, Council shows the failure and saves any replies. If the chair fails, retry it with the saved replies. If the answer is ready but hasn't reached the chat, use **Send answer** in the run details. Stopping a chat turn leaves Council running.

The desktop configuration enables `council`. The host checks `invoke_models` and `spawn_delegates` for the bundled plugin. The plugin stores presets in user scope and runs in session scope through plugin data. Chat delivery uses the normal turn queue and the run ID for deduplication.
