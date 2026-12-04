import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

function testLoadAndSaveQuotaStateRoundtripAndCorruptFallback() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-state-'));
  try {
    const stateFile = path.join(tmpDir, 'nested', 'quota-state.json');

    assertEquals(loadQuotaState(stateFile), { groups: {} }, 'Missing file');

    const sampleState = {
      groups: {
        'Gemini Models': {
          groupName: 'Gemini Models',
          fiveHour: { remainingFraction: 0.92, resetTime: '2026-12-04T14:00:00Z' },
          weekly: { remainingFraction: 0.91, resetTime: '2026-12-08T18:00:00Z' },
          measuredAt: '2026-12-04T13:00:00Z',
        },
      },
    };

    saveQuotaState(stateFile, sampleState);
    assertEquals(loadQuotaState(stateFile), sampleState, 'Save and load roundtrip');

    writeFileSync(stateFile, '{invalid', 'utf8');
    assertEquals(loadQuotaState(stateFile), { groups: {} }, 'Corrupt JSON fallback');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runStateTests() {
  return runTests(import.meta.url, [
    testResolveStateDirUsesPluginDataOrFallback,
    testLoadAndSaveQuotaStateRoundtripAndCorruptFallback,
  ]);
}
