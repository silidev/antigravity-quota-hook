# Antigravity Quota Hook

An Antigravity plugin that runs a `PostInvocation` hook right before the user needs to provide input again, queries `agy usage --json`, and displays your remaining weekly quota and consumption delta inline in the chat.

## How It Works

- **Trigger timing:** Only queries `agy usage --json` when the latest `PLANNER_RESPONSE` in the conversation transcript has no `tool_calls` (i.e. the agent is finished and waiting for user input). Intermediate tool-calling steps return immediately without delay.
- **Skipped models:** All **Gemini 4 Hydrogen** tiers (`Low`, `Medium`, `High`, `XHigh`) are skipped so quick interactive turns stay fast.
- **Inline output:** Uses `errorMessage.userMessage` so the quota line renders reliably at the end of a turn without sending any extra tokens to the model:
  `Quota: 88.9%, -1.1pp [5.0 min] Resets in 4 days.`
- **State persistence:** Stores the previous measurement in `quota-state.json` under `PLUGIN_DATA` (falling back to `.state/` inside the plugin directory).

## Installation

1. Clone this repository to a local folder.
2. Register the folder in `~/.gemini/config/plugins.json` (or place the plugin inside `~/.gemini/config/plugins/`).
3. Ensure the Antigravity CLI (`agy`) and Node.js are available on your `PATH`.

## Tests

```bash
node tests/run-tests.mjs
```
