# AGENTS.md – Antigravity Quota Hook

Wichtige Plattform-Details für künftige Änderungen:

- **Sichtbare Ausgabe ohne Modell-Tokens:** Am Turn-Ende von `PostInvocation` (ohne `tool_calls`) verwirft Antigravity `systemMessage` (auch mit `metadata.user_markdown`). Stattdessen wird `injectSteps: [{ errorMessage: { userMessage: "..." } }]` zuverlässig direkt im Chat gerendert, ohne Tokens ans Modell zu senden (Achtung: in nicht-interaktivem `agy -p`-Modus markiert `errorMessage` den Turn mit Exit-Code != 0).
- **Turn-Ende-Erkennung:** `PostInvocation` feuert nach jedem Modell-Aufruf. Ein echtes Turn-Ende (Warten auf Nutzereingabe) liegt vor, wenn im Transkript (`transcriptPath`) nach dem letzten `USER_INPUT` der letzte Step ein `PLANNER_RESPONSE` ohne `tool_calls` ist und kein `GENERIC`-Step mehr folgt. Tool-Freigabe-Dialoge mitten in einem Turn lösen `PostInvocation` nicht aus.
- **`agy usage --json`:** Liefert genaue Nachkommastellen in `command.data.groups[].buckets[].remaining_fraction` und dauert ca. 3 Sekunden (synchron blockierend im Hook).
- **Persistenz:** Wenn Antigravity `PLUGIN_DATA` setzt, wird `quota-state.json` dort abgelegt; lokal/in Tests dient `.state/` als Fallback.
