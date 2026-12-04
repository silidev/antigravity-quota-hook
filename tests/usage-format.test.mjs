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

function testComputeBucketDeltaHandlesInitialNegativeZeroAndPositive() {
  assertEquals(
    computeBucketDelta(null, { remainingFraction: 0.9, resetTime: 't1' }),
    { kind: 'initial' },
  );

  const consumed = computeBucketDelta(
    { remainingFraction: 0.9, resetTime: 't1' },
    { remainingFraction: 0.889, resetTime: 't2' },
  );
  assertEquals(consumed.kind, 'delta');
  assertEquals(Number(consumed.deltaPp.toFixed(1)), -1.1);

  const zero = computeBucketDelta(
    { remainingFraction: 0.9257, resetTime: 't1' },
    { remainingFraction: 0.9257, resetTime: 't1' },
  );
  assertEquals(zero, { kind: 'delta', deltaPp: 0 });

  const increased = computeBucketDelta(
    { remainingFraction: 0.889, resetTime: 't1' },
    { remainingFraction: 1.0, resetTime: 't2' },
  );
  assertEquals(increased.kind, 'delta');
  assertEquals(Number(increased.deltaPp.toFixed(1)), 11.1);
}

function testFormatQuotaMarkdownInitialDeltaPositiveAndThirdParty() {
  const prevIso = '2026-12-04T12:40:00Z';
  const expectedTime = formatLocalTimeHHMM(prevIso);

  const currGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 0.9257, resetTime: 'r5' },
    weekly: { remainingFraction: 0.8888, resetTime: 'rw-shifted' },
    measuredAt: '2026-12-04T12:45:00Z',
  };

  assertEquals(
    formatQuotaMarkdown(currGemini, null),
    'Quota: 88,9%',
  );

  const prevGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 0.9275, resetTime: 'r5' },
    weekly: { remainingFraction: 0.9, resetTime: 'rw' },
    measuredAt: prevIso,
  };

  assertEquals(
    formatQuotaMarkdown(currGemini, prevGemini),
    `Quota: 88,9%, -1,1pp [seit ${expectedTime}]`,
  );

  const refilledGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 1.0, resetTime: 'r5-new' },
    weekly: { remainingFraction: 1.0, resetTime: 'rw-new' },
    measuredAt: '2026-12-04T14:00:00Z',
  };

  assertEquals(
    formatQuotaMarkdown(refilledGemini, prevGemini),
    `Quota: 100,0%, +10,0pp [seit ${expectedTime}]`,
  );

  const groups = parseUsageJson(SAMPLE_USAGE_JSON);
  const claudeSnap = extractGroupSnapshot(
    selectQuotaGroup(groups, 'claude-sonnet-5-5-medium'),
    '2026-12-04T12:50:00Z',
  );
  assertEquals(
    formatQuotaMarkdown(claudeSnap, null),
    'Quota (Claude and GPT models): 98,5%',
  );
}

export function runUsageFormatTests() {
  return runTests(import.meta.url, [
    testParseAndSelectQuotaGroup,
    testComputeBucketDeltaHandlesInitialNegativeZeroAndPositive,
    testFormatQuotaMarkdownInitialDeltaPositiveAndThirdParty,
  ]);
}
