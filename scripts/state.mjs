import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Ermittelt das Verzeichnis für persistente Quota-Messwerte.
 * Bevorzugt PLUGIN_DATA (von Antigravity bereitgestellt), sonst .state im Plugin.
 */
export function resolveStateDir(pluginRoot, env = process.env) {
  if (typeof env?.PLUGIN_DATA === 'string' && env.PLUGIN_DATA.trim()) {
    return env.PLUGIN_DATA.trim();
  }
  return path.join(pluginRoot, '.state');
}

/**
 * Lädt den zuletzt gespeicherten Quota-Zustand sicher aus einer JSON-Datei.
 */
export function loadQuotaState(stateFilePath) {
  try {
    const raw = readFileSync(stateFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.groups && typeof parsed.groups === 'object') {
      return { groups: parsed.groups };
    }
  } catch {
    // Fehlende oder beschädigte Datei wird mit leerem Zustand initialisiert
  }
  return { groups: {} };
}

/**
 * Speichert den aktuellen Quota-Zustand atomar/formatiert in die JSON-Datei.
 */
export function saveQuotaState(stateFilePath, state) {
  mkdirSync(path.dirname(stateFilePath), { recursive: true });
  writeFileSync(stateFilePath, JSON.stringify(state, null, 2), 'utf8');
}
