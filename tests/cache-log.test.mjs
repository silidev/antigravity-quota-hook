import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CACHE_CSV_HEADER,
  appendCacheLogRow,
  extractTranscriptMetrics,
  formatCacheCsvRow,
  pruneConversations,
  recordCacheTurnEnd,
  recordCacheTurnStart,
} from '../scripts/cache-log.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

function testFollowUpTurnComputesGapCostAndIsolation() {
  const state = { groups: {}, logFiles: {}, conversations: {}, groupSeq: {} };
  const resetTime = '2027-01-03T10:00:00Z';

  // Turn 1: baseline turn (no idle gap)
  recordCacheTurnStart(state, {
    conversationId: 'conv-a',
    groupName: 'Gemini Models',
    model: 'gemini-helium-medium',
    remainingFraction: 0.95,
    resetTime,
    timestamp: '2026-12-27T12:00:00.000Z',
  });
  const first = recordCacheTurnEnd(state, {
    conversationId: 'conv-a',
    groupName: 'Gemini Models',
    model: 'gemini-helium-medium',
    remainingFraction: 0.9485,
    resetTime,
    timestamp: '2026-12-27T12:01:00.000Z',
    orchestrator: false,
    swarm: false,
    transcriptMetrics: { transcriptBytes: 10240, turnIndex: 1, turnSteps: 3, turnToolCalls: 1 },
  });
  assertEquals(first.idleGapMin, null);
  assertEquals(first.isIsolated, true);
  assertEquals(first.sameReset, true);
  assertEquals(Number(first.costPp.toFixed(4)), 0.15);

  // Turn 2: 3.5 min later, isolated
  recordCacheTurnStart(state, {
    conversationId: 'conv-a',
    groupName: 'Gemini Models',
    model: 'gemini-helium-medium',
    remainingFraction: 0.9485,
    resetTime,
    timestamp: '2026-12-27T12:04:30.000Z',
  });
  const second = recordCacheTurnEnd(state, {
    conversationId: 'conv-a',
    groupName: 'Gemini Models',
    model: 'gemini-helium-medium',
    remainingFraction: 0.9462,
    resetTime,
    timestamp: '2026-12-27T12:05:30.000Z',
    orchestrator: false,
    swarm: false,
    transcriptMetrics: { transcriptBytes: 20480, turnIndex: 2, turnSteps: 4, turnToolCalls: 2 },
  });
  assertEquals(Number(second.idleGapMin.toFixed(2)), 3.5);
  assertEquals(Number(second.turnDurMin.toFixed(2)), 1);
  assertEquals(second.modelChanged, false);
  assertEquals(second.isIsolated, true);
  assertEquals(Number(second.costPp.toFixed(4)), 0.23);

  // Turn 3: overlapped by conv-b in the same group
  recordCacheTurnStart(state, {
    conversationId: 'conv-a',
    groupName: 'Gemini Models',
    model: 'gemini-helium-medium',
    remainingFraction: 0.9462,
    resetTime,
    timestamp: '2026-12-27T12:10:00.000Z',
  });
  recordCacheTurnStart(state, {
    conversationId: 'conv-b',
    groupName: 'Gemini Models',
    model: 'gemini-helium-medium',
    remainingFraction: 0.945,
    resetTime,
    timestamp: '2026-12-27T12:10:15.000Z',
  });
  const third = recordCacheTurnEnd(state, {
    conversationId: 'conv-a',
    groupName: 'Gemini Models',
    model: 'gemini-4-hydrogen-medium',
    remainingFraction: 0.942,
    resetTime,
    timestamp: '2026-12-27T12:11:00.000Z',
    orchestrator: false,
    swarm: false,
    transcriptMetrics: { transcriptBytes: 30720, turnIndex: 3, turnSteps: 2, turnToolCalls: 0 },
  });
  assertEquals(third.isIsolated, false);
  assertEquals(third.modelChanged, true);
  assertEquals(third.prevModel, 'gemini-helium-medium');
}

function testPruneAndTranscriptMetricsAndCsvAppend() {
  const pruned = pruneConversations(
    {
      old: { lastEndAt: '2026-12-01T00:00:00Z' },
      fresh: { lastEndAt: '2026-12-26T00:00:00Z' },
    },
    '2026-12-27T12:00:00Z',
  );
  assertEquals(Object.keys(pruned), ['fresh']);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-cache-log-'));
  try {
    const transcriptFile = path.join(tmpDir, 'transcript.jsonl');
    const steps = [
      { type: 'USER_INPUT', content: 'hi' },
      { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', tool_calls: [{ name: 'a' }] },
      { type: 'GENERIC' },
      { type: 'USER_INPUT', content: 'next' },
      { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', tool_calls: [{ name: 'b' }, { name: 'c' }] },
      { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium' },
    ];
    writeFileSync(transcriptFile, steps.map((s) => JSON.stringify(s)).join('\n'), 'utf8');
    const metrics = extractTranscriptMetrics(steps, transcriptFile);
    assertEquals(metrics.turnIndex, 2);
    assertEquals(metrics.turnSteps, 2);
    assertEquals(metrics.turnToolCalls, 2);
    assertEquals(metrics.transcriptBytes > 0, true);

    const csvPath = path.join(tmpDir, 'cache-ttl-log.csv');
    const entry = {
      timestampStart: '2026-12-27T12:00:00.000Z',
      timestampEnd: '2026-12-27T12:01:00.000Z',
      localHour: 13,
      dayOfWeek: 0,
      conversationId: 'conv-1',
      groupName: 'Gemini Models',
      prevModel: 'gemini-helium-medium',
      model: 'gemini-helium-medium',
      modelChanged: false,
      orchestrator: false,
      swarm: false,
      idleGapMin: 4.25,
      turnDurMin: 1.0,
      remainingFracStart: 0.912345,
      remainingFracEnd: 0.910123,
      costPp: 0.2222,
      isIsolated: true,
      sameReset: true,
      transcriptBytes: 12345,
      turnIndex: 2,
      turnSteps: 3,
      turnToolCalls: 1,
    };
    appendCacheLogRow(csvPath, entry);
    const lines = readFileSync(csvPath, 'utf8').trim().split('\n');
    assertEquals(lines.length, 2);
    assertEquals(lines[0], CACHE_CSV_HEADER);
    assertEquals(lines[1], formatCacheCsvRow(entry));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runCacheLogTests() {
  return runTests(import.meta.url, [
    testFollowUpTurnComputesGapCostAndIsolation,
    testPruneAndTranscriptMetricsAndCsvAppend,
  ]);
}
