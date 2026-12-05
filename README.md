# Antigravity Quota Hook

A lightweight Google Antigravity plugin that shows your remaining weekly quota right in the chat whenever the agent finishes a reply and waits for your next message.

## What You See in Chat

After each finished reply, a single line appears below the agent's message:

```text
Quota: 88.9%, -1.1pp [5.0 min] Resets in 4 days.
```

Each part means:

- **`Quota:`** — Label for Gemini models. When using Claude or GPT models, the model group is shown in parentheses (e.g. `Quota (Claude and GPT models):`).
- **`88.9%`** — Your remaining weekly quota for that model group.
- **`-1.1pp`** — The change in remaining weekly quota (in percentage points) since the previous measurement.
  - Because this compares your current account quota against the previous check, it also reflects any quota used by other chats or skipped fast-model turns in the meantime.
  - A positive value (e.g. `+10.0pp`) appears if your quota refilled or reset since the last check.
  - Omitted on the very first measurement.
- **`[5.0 min]`** — The time in minutes that has passed since the previous quota measurement—in other words, the time span over which the `-1.1pp` change occurred. Omitted on the very first measurement.
- **`Resets in 4 days.`** — Approximate number of days until your weekly quota resets (`<1 day` when less than 12 hours remain; omitted when no reset timer is active).

> **Note on appearance:** Antigravity displays this line with an `Error` label in the chat UI. This is expected—nothing went wrong and your conversation is unaffected.

## When It Appears

- Shown automatically only when the agent finishes and waits for your next input (never during intermediate steps).
- Automatically skipped for all **Gemini 4 Hydrogen** models (`Low`, `Medium`, `High`, `XHigh`) so quick replies remain instant.
- Adds roughly 3 seconds right before your next input prompt appears.

## Where Data & Logs Are Stored

- **Latest measurement:** Stored in `.state/quota-state.json` inside the plugin folder (or inside Antigravity's plugin data directory if `PLUGIN_DATA` is set).
- **Measurement log:** Each check appends a row to `.state/logs/quota-log-YYYY-MM-DD.csv` with the following columns:
  - `timestamp`, `conversation_name`, `conversation_id`, `group`, `model`, `orchestrator` (`true`/`false`), `swarm` (`true`/`false`), `weekly_remaining_pct`, `delta_pp`, `elapsed_min`, `reset_time`.
- **Automatic rotation:** Whenever your weekly quota resets, a new log file is started automatically so individual log files stay small.

## Installation

**Requirements:** Google Antigravity CLI (`agy`) and Node.js available on your `PATH`.

1. Clone this repository to a local folder.
2. Place the folder in `~/.gemini/config/plugins/`, or register its path in `~/.gemini/config/plugins.json`.
3. The plugin loads automatically and takes effect on your next turn. You can enable or disable it anytime under **Customizations** in Antigravity.
