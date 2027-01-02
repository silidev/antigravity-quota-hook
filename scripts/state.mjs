import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Resolves the directory used to persist previous quota snapshots.
 * Prefers PLUGIN_DATA (provided by Antigravity), otherwise falls back to .state/.
 */
export function resolveStateDir(pluginRoot, env = process.env) {
  if (typeof env?.PLUGIN_DATA === 'string' && env.PLUGIN_DATA.trim()) {
    return env.PLUGIN_DATA.trim();
  }
  return path.join(pluginRoot, '.state');
}

/**
 * Safely loads the previously saved quota state from JSON.
 * Preserves backward compatibility with older state files missing `logFiles`.
 */
export function loadQuotaState(stateFilePath) {
  try {
    const raw = readFileSync(stateFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.groups && typeof parsed.groups === 'object') {
      const logFiles =
        parsed.logFiles && typeof parsed.logFiles === 'object' ? parsed.logFiles : {};
      const conversations =
        parsed.conversations && typeof parsed.conversations === 'object'
          ? parsed.conversations
          : {};
      const groupSeq =
        parsed.groupSeq && typeof parsed.groupSeq === 'object' ? parsed.groupSeq : {};
      const recentSamples =
        parsed.recentSamples && typeof parsed.recentSamples === 'object'
          ? parsed.recentSamples
          : {};
      return { groups: parsed.groups, logFiles, conversations, groupSeq, recentSamples };
    }
  } catch {
    // Missing or corrupt file falls back to an empty state
  }
  return { groups: {}, logFiles: {}, conversations: {}, groupSeq: {}, recentSamples: {} };
}

/**
 * Persists the current quota state to disk.
 */
export function saveQuotaState(stateFilePath, state) {
  mkdirSync(path.dirname(stateFilePath), { recursive: true });
  writeFileSync(stateFilePath, JSON.stringify(state, null, 2), 'utf8');
}
