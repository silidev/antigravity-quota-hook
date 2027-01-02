import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadQuotaState, resolveStateDir, saveQuotaState } from '../scripts/state.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

function testResolveStateDirUsesPluginDataOrFallback() {
  assertEquals(
    resolveStateDir('C:\\plugin', { PLUGIN_DATA: 'C:\\data\\quota' }),
    'C:\\data\\quota',
  );
  assertEquals(
    resolveStateDir('C:\\plugin', {}),
    path.join('C:\\plugin', '.state'),
  );
}

function testLoadAndSaveQuotaStateRoundtripAndBackwardCompatibility() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-state-'));
  try {
    const stateFile = path.join(tmpDir, 'nested', 'quota-state.json');

    assertEquals(
      loadQuotaState(stateFile),
      { groups: {}, logFiles: {}, conversations: {}, groupSeq: {}, recentSamples: {} },
      'Missing file',
    );

    const legacyState = {
      groups: {
        'Gemini Models': {
          groupName: 'Gemini Models',
          fiveHour: { remainingFraction: 0.92, resetTime: '2026-12-04T14:00:00Z' },
          weekly: { remainingFraction: 0.91, resetTime: '2026-12-08T18:00:00Z' },
          measuredAt: '2026-12-04T13:00:00Z',
        },
      },
    };
    saveQuotaState(stateFile, legacyState);
    assertEquals(
      loadQuotaState(stateFile),
      { groups: legacyState.groups, logFiles: {}, conversations: {}, groupSeq: {}, recentSamples: {} },
      'Legacy state without logFiles',
    );

    const fullState = {
      ...legacyState,
      logFiles: {
        'Gemini Models': path.join(tmpDir, 'logs', 'quota-log-2026-12-04.csv'),
      },
      conversations: {
        'conv-1': { lastEndAt: '2026-12-04T13:05:00Z', lastEndModel: 'gemini-helium-medium', lastEndGroup: 'Gemini Models' },
      },
      groupSeq: {
        'Gemini Models': 4,
      },
      recentSamples: {},
    };
    saveQuotaState(stateFile, fullState);
    assertEquals(loadQuotaState(stateFile), fullState, 'Full state roundtrip');

    writeFileSync(stateFile, '{invalid', 'utf8');
    assertEquals(
      loadQuotaState(stateFile),
      { groups: {}, logFiles: {}, conversations: {}, groupSeq: {}, recentSamples: {} },
      'Corrupt JSON fallback',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runStateTests() {
  return runTests(import.meta.url, [
    testResolveStateDirUsesPluginDataOrFallback,
    testLoadAndSaveQuotaStateRoundtripAndBackwardCompatibility,
  ]);
}
