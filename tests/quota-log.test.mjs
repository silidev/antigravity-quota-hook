import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CSV_HEADER,
  appendQuotaLogRow,
  escapeCsvField,
  isWeeklyQuotaReset,
  resolveActiveLogPath,
} from '../scripts/quota-log.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

function testEscapeCsvField() {
  assertEquals(escapeCsvField('plain'), 'plain');
  assertEquals(escapeCsvField('Quota, test'), '"Quota, test"');
  assertEquals(escapeCsvField('Say "Hi"'), '"Say ""Hi"""');
  assertEquals(escapeCsvField('line1\nline2'), '"line1\nline2"');
}

function testIsWeeklyQuotaReset() {
  assertEquals(
    isWeeklyQuotaReset(
      { remainingFraction: 0.9, resetTime: '2026-12-08T18:30:00Z' },
      { remainingFraction: 0.895, resetTime: '2026-12-08T18:35:00Z' },
    ),
    false,
    'Minor reset_time drift and normal consumption',
  );

  assertEquals(
    isWeeklyQuotaReset(
      { remainingFraction: 0.5, resetTime: '2026-12-08T18:30:00Z' },
      { remainingFraction: 0.99, resetTime: '2026-12-08T18:30:00Z' },
    ),
    true,
    'Remaining fraction jumped up >1pp',
  );

  assertEquals(
    isWeeklyQuotaReset(
      { remainingFraction: 0.95, resetTime: '2026-12-08T18:30:00Z' },
      { remainingFraction: 0.94, resetTime: '2026-12-15T18:30:00Z' },
    ),
    true,
    'Reset time jumped by >12 hours',
  );
}

function testResolveActiveLogPathKeepsAndRotates() {
  const logsDir = path.join('C:\\logs');
  const existing = path.join(logsDir, 'quota-log-2026-12-05.csv');

  assertEquals(
    resolveActiveLogPath(logsDir, existing, false, '2026-12-05T12:00:00Z'),
    existing,
    'Keeps existing file when no reset occurred',
  );

  const rotatedSameDay = resolveActiveLogPath(
    logsDir,
    existing,
    true,
    '2026-12-05T12:30:00Z',
  );
  assertEquals(
    rotatedSameDay !== existing,
    true,
    'Rotates to a distinct filename on same-day reset',
  );

  const rotatedNextDay = resolveActiveLogPath(
    logsDir,
    existing,
    true,
    '2026-12-12T12:30:00Z',
  );
  assertEquals(
    path.basename(rotatedNextDay),
    'quota-log-2026-12-12.csv',
    'Uses clean date filename on new day',
  );
}

function testAppendQuotaLogRowWritesHeaderOnce() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-log-test-'));
  try {
    const logPath = path.join(tmpDir, 'logs', 'quota-log-2026-12-05.csv');
    appendQuotaLogRow(logPath, {
      timestamp: '2026-12-05T11:00:00Z',
      event: 'turn_start',
      conversationName: 'Quota, Chat',
      conversationId: 'cid-1',
      groupName: 'Gemini Models',
      model: 'gemini-4-neon-high',
      orchestrator: true,
      swarm: false,
      weeklyRemainingPct: 88.91,
      deltaPp: null,
      elapsedMin: null,
      resetTime: '2026-12-08T18:30:13Z',
    });

    appendQuotaLogRow(logPath, {
      timestamp: '2026-12-05T11:05:00Z',
      event: 'turn_end',
      conversationName: 'Quota, Chat',
      conversationId: 'cid-1',
      groupName: 'Gemini Models',
      model: 'gemini-4-neon-high',
      orchestrator: false,
      swarm: true,
      weeklyRemainingPct: 87.8,
      deltaPp: -1.11,
      elapsedMin: 5.0,
      resetTime: '2026-12-08T18:30:13Z',
    });

    const lines = readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
    assertEquals(lines.length, 3, 'Header plus two rows');
    assertEquals(lines[0], CSV_HEADER);
    assertEquals(
      lines[1],
      '2026-12-05T11:00:00Z,turn_start,"Quota, Chat",cid-1,Gemini Models,gemini-4-neon-high,true,false,88.9,,,2026-12-08T18:30:13Z',
    );
    assertEquals(
      lines[2],
      '2026-12-05T11:05:00Z,turn_end,"Quota, Chat",cid-1,Gemini Models,gemini-4-neon-high,false,true,87.8,-1.1,5.0,2026-12-08T18:30:13Z',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runQuotaLogTests() {
  return runTests(import.meta.url, [
    testEscapeCsvField,
    testIsWeeklyQuotaReset,
    testResolveActiveLogPathKeepsAndRotates,
    testAppendQuotaLogRowWritesHeaderOnce,
  ]);
}
