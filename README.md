# Antigravity Quota Hook

Privates Antigravity-Plugin, das über einen `PostInvocation`-Hook direkt vor jeder neuen Nutzereingabe den aktuellen Quota-Stand per `agy usage --json` abruft und den Verbrauch seit der letzten Messung kompakt im Chat einblendet.

## Funktionsweise

- **Auslösezeitpunkt:** Läuft nur dann, wenn der letzte `PLANNER_RESPONSE`-Eintrag im Transkript keine `tool_calls` enthält (also sobald der Agent fertig ist und auf eine Nutzereingabe wartet).
- **Übersprungene Modelle:** Alle **Gemini 4 Hydrogen**-Stufen (`Low`, `Medium`, `High`, `XHigh`) werden übersprungen, damit kurze Wartezeiten nicht verlängert werden.
- **Anzeige:** Nutzt `errorMessage.userMessage`, sodass die Zeile zuverlässig am Turn-Ende im Chat erscheint, ohne Tokens ans Modell zu senden:
  `Quota: 5h -0,18 % (Rest: 92,57 %) | Woche -0,06 % (Rest: 92,11 %) [seit 13:40]`
- **Zustandsspeicher:** Speichert den letzten Messwert in `quota-state.json` (unter `PLUGIN_DATA`, sonst `.state/`).

## Tests

```powershell
node tests/run-tests.mjs
```
