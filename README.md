# Antigravity Quota Hook

A lightweight Google Antigravity plugin that measures your weekly quota when you send a chat message and shows your remaining weekly quota and exact turn consumption right in the chat whenever the agent finishes a reply.

## What You See in Chat

After each finished reply, a single line appears below the agent's message:

```text
45k, 81% 4.3d, 50% 3.5h, 0.2pp Nm, 19%/d 14%/h 🟢
```

When multiple models run in one turn (e.g. Plan + Execute), all model codes are shown in order:

```text
45k, 81% 4.3d, 50% 3.5h, 0.2pp Nm→Hm, 19%/d 14%/h 🟢
```

For fast turns that run only a model listed in `skippedModels` (`config.json`), quota polling is skipped and the model is still shown:

```text
Quota: skipped | Model: Helium Low
```

Each part means:

- **`Quota:`** — Label for Gemini models. When using Claude or GPT models, the model group is shown in parentheses (e.g. `Quota (Claude and GPT models):`).
- **`88.9%`** — Your remaining weekly quota for that model group.
- **`-1.1pp`** — The change in remaining weekly quota (in percentage points) since the previous measurement (normally the silent baseline taken when you sent your message).
  - Because this compares your current account quota against the previous check, it also reflects any quota used by other concurrent chats or skipped fast-model turns in the meantime.
  - A positive value (e.g. `+10.0pp`) appears if your quota refilled or reset since the last check.
  - Omitted on the very first measurement.
- **`[5.0 min]`** — The time in minutes that has passed since the previous quota measurement—in other words, the time span over which the `-1.1pp` change occurred. Omitted on the very first measurement.
- **`Resets in 4 days.`** — Number of days until your weekly quota resets (shown with one decimal place when under 3 days, e.g. `1.5 days`, or `<0.1 days` when under ~1.2 hours; omitted when no reset timer is active).
- **`Model:` / `Models:`** — Compact short name(s) of the model(s) that ran in the turn, deduplicated in execution order.

> **Note on appearance:** Antigravity displays this line with an `Error` label in the chat UI. This is expected—nothing went wrong and your conversation is unaffected.

## When It Measures & Appears

- **When you send a new message:** Quietly records a baseline measurement (`turn_start`) in the log and updates the last-known quota without cluttering the chat.
- **When the agent finishes a reply:** Measures again (`turn_end`), appends to the log, and displays the single-line summary right below the reply. Intermediate tool calls are never delayed.
- **Skipped models:** Quota polling (`agy usage`) is skipped only when every model used in the turn is listed in `skippedModels` inside `config.json` (e.g. `gemini-helium-low`), so quick low-cost replies remain instant (displaying `Quota: skipped | Model: ...`). You can add or remove model IDs, display names, or short names in `config.json` anytime without restarting. If any step in the turn used a non-skipped model (such as Plan+Execute), quota is measured normally and all turn models are listed.
- Adds roughly 3 seconds at turn start and again right before your next input prompt appears.

## Where Data & Logs Are Stored

- **Latest measurement:** Stored in `.state/quota-state.json` inside the plugin folder (or inside Antigravity's plugin data directory if `PLUGIN_DATA` is set).
- **Measurement log:** Each check appends a row to `.state/logs/quota-log-YYYY-MM-DD.csv` with the following columns:
  - `timestamp`, `event` (`turn_start` / `turn_end`), `conversation_name`, `conversation_id`, `group`, `model`, `orchestrator` (`true`/`false`), `swarm` (`true`/`false`), `weekly_remaining_pct`, `delta_pp`, `elapsed_min`, `reset_time`.
- **Automatic rotation:** Whenever your weekly quota resets, a new log file is started automatically so individual log files stay small.

## Installation

**Requirements:** Google Antigravity CLI (`agy`) and Node.js available on your `PATH`.

1. Clone this repository to a local folder.
2. Place the folder in `~/.gemini/config/plugins/`, or register its path in `~/.gemini/config/plugins.json`.
3. The plugin loads automatically and takes effect on your next turn. You can enable or disable it anytime under **Customizations** in Antigravity.

## In Testing

- **Ultra-compact quota line + pace & warnings:** Shows `45k, 81% 4.3d, 50% 3.5h, 0.2pp Nm, 19%/d 14%/h 🟢` — conversation context tokens (`!` at `>= 100k`), weekly remaining `%` and days to reset, 5-hour remaining `%` and hours to reset, weekly change in `pp` (no `-` for consumption, `+` only on refill/reset), super-short model codes (`N`/`C`/`H` for Helium/`Op`/`So`/`Ha` + `l`/`m`/`h`/`x`, e.g. `Nm`, `Hl`; `ON`/`OC` for Orchestrator; joined with `→`), remaining daily/hourly budget rates (`%/d`, `%/h`), and a `🟢` surplus marker when ahead of weekly pace. Prepends `⚠️ 5h: ...` or `⚠️ Woche: ...` lines when the 5-hour burn rate risks running out before reset or weekly quota falls behind pace.
- **Non-Medium thinking effort warning:** Prepends a visible `⚠️ Thinking: <Low|High|XHigh> (not Medium)` line above the chat quota banner whenever a turn used a thinking level other than `Medium` (including skipped models), so accidental leftover Low/High/XHigh settings are immediately noticeable.
- **Cache-TTL logging & analysis:** Appends full-precision per-turn metrics (idle gap since previous turn in the same conversation, exact `remaining_fraction` start/end, cost in pp, isolation flag, transcript size, turn/step/tool counts, local hour) to `.state/logs/cache-ttl-log.csv`, and displays `Pause X.Xm` in the chat quota line on follow-up turns. Run `node scripts/analyze-cache-ttl.mjs` to inspect quota cost by idle gap, model, and time of day.
- **24h Weekly Reset Reminder (Windows):** Checks `agy usage --json` every 2 hours via Windows Task Scheduler (`scripts/Register-QuotaResetReminderTask.ps1`) and sends a notification 24 hours before any model group's weekly quota resets (`scripts/Check-QuotaResetReminder.ps1`).
- **Auto-reset to a lighter model after planning turns (Windows, optional):** Configure `autoResetModel` in `config.json` (or an untracked `config.local.json` override) with `enabled: true`, `targetModel`, `targetLevel`, `switchScriptPath`, and `onlyWhenForeground: true`. After a finished Orchestrator/planner turn, switches back in the background only if Antigravity is the active foreground window.

## More Antigravity Tools

This project is part of [agyTools](https://github.com/silidev/agyTools) — a collection of tools and plugins for Google Antigravity. Check out the full list there for more utilities.
- Searchable web catalog: [silidev.github.io](https://silidev.github.io/#antigravity)
