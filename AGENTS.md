# AGENTS.md – Antigravity Quota Hook

Non-obvious platform details for future maintenance:

- **Visible output without model tokens:** At the end of a `PostInvocation` turn (no `tool_calls`), Antigravity ignores `systemMessage` steps (including `metadata.user_markdown`). Returning `injectSteps: [{ errorMessage: { userMessage: "..." } }]` renders reliably inline in the chat without sending tokens to the model (note: in non-interactive `agy -p` mode, `errorMessage` marks the turn with a non-zero exit code).
- **Turn-end detection:** `PostInvocation` fires after every model invocation. A true turn-end (waiting for user input) is detected when the latest step after the last `USER_INPUT` in `transcriptPath` is a `PLANNER_RESPONSE` with no `tool_calls` and no trailing `GENERIC` tool-result steps. Mid-turn permission prompts do not trigger `PostInvocation`.
- **`agy usage --json`:** Returns full floating-point precision in `command.data.groups[].buckets[].remaining_fraction` and takes ~3 seconds synchronously. Its `reset_time` can shift slightly between calls, so delta calculation must not treat `reset_time` changes as a reset.
- **Persistence:** Uses `PLUGIN_DATA` when set by Antigravity, otherwise falls back to `.state/quota-state.json`.
