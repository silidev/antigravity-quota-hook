# AGENTS.md – Antigravity Quota Hook

Non-obvious platform details for future maintenance:

- **Turn-start measurement (`PreInvocation`):** Runs only when `isStartOfUserTurn(steps, hookInput)` is true (empty transcript at `invocationNum === 0`, or latest step after `USER_INPUT` has no `PLANNER_RESPONSE` yet). Updates `quota-state.json` and logs a `turn_start` row silently (`{}` on stdout, no chat banner).
- **Visible turn-end output without model tokens (`PostInvocation`):** At the end of a `PostInvocation` turn (no `tool_calls`), Antigravity ignores `systemMessage` steps (including `metadata.user_markdown`). Returning `injectSteps: [{ errorMessage: { userMessage: "..." } }]` renders reliably inline in the chat without sending tokens to the model (note: in non-interactive `agy -p` mode, `errorMessage` marks the turn with a non-zero exit code).
- **Turn-end detection:** `PostInvocation` fires after every model invocation. A true turn-end (waiting for user input) is detected when the latest step after the last `USER_INPUT` in `transcriptPath` is a `PLANNER_RESPONSE` with no `tool_calls` and no trailing `GENERIC` tool-result steps. Mid-turn permission prompts do not trigger `PostInvocation`.
- **Model skip rule:** Only Gemini 4 Hydrogen `Low` and `Medium` are skipped; `High` and `XHigh` are measured.
- **`agy usage --json`:** Returns full floating-point precision in `command.data.groups[].buckets[].remaining_fraction` and takes ~3 seconds synchronously. Its `reset_time` can shift slightly between calls, so log rotation only triggers on >12h `reset_time` jumps or >1pp increases in `remaining_fraction`.
- **Conversation title lookup:** `fetchConversationName` queries local `ConversationService/GetConversation` (1.5s timeout) via `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN`, falling back to `conversationId`.
- **Persistence & log rotation:** Uses `PLUGIN_DATA` when set by Antigravity, otherwise falls back to `.state/quota-state.json` and `.state/logs/quota-log-YYYY-MM-DD.csv` (rotating to a new file on weekly reset).
