import {
  computeBucketDelta,
  extractGroupSnapshot,
  formatLocalTimeHHMM,
  formatQuotaMarkdown,
  parseUsageJson,
  selectQuotaGroup,
} from '../scripts/usage-format.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

const SAMPLE_USAGE_JSON = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              window: 'weekly',
              remaining_fraction: 0.9211,
              reset_time: '2026-12-08T18:30:13Z',
            },
            {
              id: 'gemini-5h',
              window: '5h',
              remaining_fraction: 0.9257,
              reset_time: '2026-12-04T13:56:07Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              window: 'weekly',
              remaining_fraction: 0.985,
              reset_time: '2026-12-09T00:00:00Z',
            },
            {
              id: '3p-5h',
              window: '5h',
              remaining_fraction: 0.95,
              reset_time: '2026-12-04T15:00:00Z',
            },
          ],
        },
      ],
    },
  },
});

function testParseAndSelectQuotaGroup() {
  const groups = parseUsageJson(SAMPLE_USAGE_JSON);
  assertEquals(groups.length, 2);

  const gemini = selectQuotaGroup(groups, 'gemini-4-neon-high');
  assertEquals(gemini.name, 'Gemini Models');

  const claude = selectQuotaGroup(groups, 'claude-opus-5-5-high');
  assertEquals(claude.name, 'Claude and GPT models');
}

function testComputeBucketDeltaHandlesInitialDeltaZeroAndReset() {
  assertEquals(
    computeBucketDelta(null, { remainingFraction: 0.9, resetTime: 't1' }),
    { kind: 'initial' },
  );

  const normal = computeBucketDelta(
    { remainingFraction: 0.9275, resetTime: 't1' },
    { remainingFraction: 0.9257, resetTime: 't1' },
  );
  assertEquals(normal.kind, 'delta');
  assertEquals(Number(normal.usedPercent.toFixed(2)), 0.18);

  const zero = computeBucketDelta(
    { remainingFraction: 0.9257, resetTime: 't1' },
    { remainingFraction: 0.9257, resetTime: 't1' },
  );
  assertEquals(zero, { kind: 'delta', usedPercent: 0 });

  assertEquals(
    computeBucketDelta(
      { remainingFraction: 0.5, resetTime: 't1' },
      { remainingFraction: 1.0, resetTime: 't2' },
    ),
    { kind: 'reset' },
  );

  assertEquals(
    computeBucketDelta(
      { remainingFraction: 0.5, resetTime: 't1' },
      { remainingFraction: 0.8, resetTime: 't1' },
    ),
    { kind: 'reset' },
  );
}

function testFormatQuotaMarkdownInitialDeltaResetAndThirdParty() {
  const prevIso = '2026-12-04T12:40:00Z';
  const expectedTime = formatLocalTimeHHMM(prevIso);

  const currGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 0.9257, resetTime: 'r5' },
    weekly: { remainingFraction: 0.9211, resetTime: 'rw' },
    measuredAt: '2026-12-04T12:45:00Z',
  };

  assertEquals(
    formatQuotaMarkdown(currGemini, null),
    'Quota: 5h Rest: 92,57 % | Woche Rest: 92,11 % (Startmessung)',
  );

  const prevGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 0.9275, resetTime: 'r5' },
    weekly: { remainingFraction: 0.9217, resetTime: 'rw' },
    measuredAt: prevIso,
  };

  assertEquals(
    formatQuotaMarkdown(currGemini, prevGemini),
    `Quota: 5h -0,18 % (Rest: 92,57 %) | Woche -0,06 % (Rest: 92,11 %) [seit ${expectedTime}]`,
  );

  const resetGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 1.0, resetTime: 'r5-new' },
    weekly: { remainingFraction: 0.9211, resetTime: 'rw' },
    measuredAt: '2026-12-04T14:00:00Z',
  };

  assertEquals(
    formatQuotaMarkdown(resetGemini, prevGemini),
    `Quota: 5h Reset (Rest: 100,00 %) | Woche -0,06 % (Rest: 92,11 %) [seit ${expectedTime}]`,
  );

  const groups = parseUsageJson(SAMPLE_USAGE_JSON);
  const claudeSnap = extractGroupSnapshot(
    selectQuotaGroup(groups, 'claude-sonnet-5-5-medium'),
    '2026-12-04T12:50:00Z',
  );
  assertEquals(
    formatQuotaMarkdown(claudeSnap, null),
    'Quota (Claude and GPT models): 5h Rest: 95,00 % | Woche Rest: 98,50 % (Startmessung)',
  );
}

export function runUsageFormatTests() {
  return runTests(import.meta.url, [
    testParseAndSelectQuotaGroup,
    testComputeBucketDeltaHandlesInitialDeltaZeroAndReset,
    testFormatQuotaMarkdownInitialDeltaResetAndThirdParty,
  ]);
}
