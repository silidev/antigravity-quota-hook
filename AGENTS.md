# AGENTS.md – Antigravity Quota Hook

Wichtige Plattform-Details für künftige Änderungen:

- **Sichtbare Ausgabe ohne Modell-Tokens:** `PostInvocation`-Hooks können über `injectSteps: [{ systemMessage: { systemMessage: "", metadata: { user_markdown: "..." } } }]` Markdown direkt im Chat einblenden, ohne dass das Modell diesen Text sieht.
- **Turn-Ende-Erkennung:** `PostInvocation` feuert nach jedem Modell-Aufruf. Ein echtes Turn-Ende (Warten auf Nutzereingabe) liegt vor, wenn im Transkript (`transcriptPath`) nach dem letzten `USER_INPUT` der letzte Step ein `PLANNER_RESPONSE` ohne `tool_calls` ist und kein `GENERIC`-Step mehr folgt. Tool-Freigabe-Dialoge mitten in einem Turn lösen `PostInvocation` nicht aus.
- **`agy usage --json`:** Liefert genaue Nachkommastellen in `command.data.groups[].buckets[].remaining_fraction` und dauert ca. 3 Sekunden (synchron blockierend im Hook).
- **Persistenz:** Wenn Antigravity `PLUGIN_DATA` setzt, wird `quota-state.json` dort abgelegt; lokal/in Tests dient `.state/` als Fallback.
