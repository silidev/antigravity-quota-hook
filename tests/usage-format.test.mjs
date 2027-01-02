import {
  computeBucketDelta,
  extractGroupSnapshot,
  extractModelEffort,
  formatContextPrefix,
  formatContextTokensK,
  formatEffortWarning,
  formatElapsedMinutes,
  formatModelsTag,
  formatPauseTag,
  formatQuotaMarkdown,
  formatResetInDays,
  formatShortModelName,
  formatSkippedQuotaMarkdown,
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

function testFormatResetInDays() {
  assertEquals(
    formatResetInDays('2026-12-08T18:30:00Z', '2026-12-04T15:00:00Z'),
    ' Resets in 4 days.',
  );
  assertEquals(
    formatResetInDays('2026-12-07T14:00:00Z', '2026-12-04T15:00:00Z'),
    ' Resets in 3 days.',
  );
  assertEquals(
    formatResetInDays('2026-12-06T22:12:00Z', '2026-12-04T15:00:00Z'),
    ' Resets in 2.3 days.',
  );
  assertEquals(
    formatResetInDays('2026-12-05T15:00:00Z', '2026-12-04T15:00:00Z'),
    ' Resets in 1.0 days.',
  );
  assertEquals(
    formatResetInDays('2026-12-04T20:00:00Z', '2026-12-04T15:00:00Z'),
    ' Resets in 0.2 days.',
  );
  assertEquals(
    formatResetInDays('2026-12-04T15:30:00Z', '2026-12-04T15:00:00Z'),
    ' Resets in <0.1 days.',
  );
  assertEquals(
    formatResetInDays('1970-01-01T00:00:00Z', '2026-12-04T15:00:00Z'),
    '',
  );
}

function testFormatElapsedMinutes() {
  assertEquals(
    formatElapsedMinutes('2026-12-04T12:40:00Z', '2026-12-04T12:45:00Z'),
    '5.0 min',
  );
  assertEquals(
    formatElapsedMinutes('2026-12-04T12:40:00Z', '2026-12-04T12:40:18Z'),
    '0.3 min',
  );
  assertEquals(
    formatElapsedMinutes('2026-12-04T12:45:00Z', '2026-12-04T12:40:00Z'),
    '',
  );
}

function testFormatQuotaMarkdownInitialDeltaPositiveAndThirdParty() {
  const prevIso = '2026-12-04T12:40:00Z';

  const currGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 0.9257, resetTime: 'r5' },
    weekly: { remainingFraction: 0.8888, resetTime: '2026-12-08T18:30:13Z' },
    measuredAt: '2026-12-04T12:45:00Z',
  };

  assertEquals(
    formatQuotaMarkdown(currGemini, null),
    'Quota: 88.9%, 4 d left',
  );

  const prevGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 0.9275, resetTime: 'r5' },
    weekly: { remainingFraction: 0.9, resetTime: '2026-12-08T18:30:00Z' },
    measuredAt: prevIso,
  };

  assertEquals(
    formatQuotaMarkdown(currGemini, prevGemini),
    'Quota: 88.9%, -1.1pp, 4 d left, 5.0m',
  );

  const refilledGemini = {
    groupName: 'Gemini Models',
    fiveHour: { remainingFraction: 1.0, resetTime: 'r5-new' },
    weekly: { remainingFraction: 1.0, resetTime: '2026-12-11T14:00:00Z' },
    measuredAt: '2026-12-04T14:00:00Z',
  };

  assertEquals(
    formatQuotaMarkdown(refilledGemini, prevGemini),
    'Quota: 100.0%, +10.0pp, 7 d left, 80.0m',
  );

  const groups = parseUsageJson(SAMPLE_USAGE_JSON);
  const claudeSnap = extractGroupSnapshot(
    selectQuotaGroup(groups, 'claude-sonnet-5-5-medium'),
    '2026-12-04T12:50:00Z',
  );
  assertEquals(
    formatQuotaMarkdown(claudeSnap, null),
    'Claude: 98.5%, 4 d left',
  );
}

function testFormatShortModelNameAndModelsTag() {
  assertEquals(formatShortModelName('gemini-4-neon-medium'), 'Neon Medium');
  assertEquals(formatShortModelName('gemini-4-hydrogen-xhigh'), 'Hydrogen XHigh');
  assertEquals(formatShortModelName('Gemini 4 Hydrogen (Low)'), 'Hydrogen Low');
  assertEquals(formatShortModelName('gemini-helium-low'), 'Helium Low');
  assertEquals(formatShortModelName('Gemini Helium Low'), 'Helium Low');
  assertEquals(formatShortModelName('claude-opus-5-5-high'), 'Claude Opus 5.5 High');
  assertEquals(formatShortModelName('gpt-5-high'), 'GPT-5 High');
  assertEquals(formatShortModelName('custom-model'), 'custom-model');
  assertEquals(formatShortModelName(''), '');

  assertEquals(formatModelsTag([]), '');
  assertEquals(formatModelsTag(['gemini-4-neon-high']), 'Model: Neon High');
  assertEquals(
    formatModelsTag(['gemini-4-neon-medium', 'gemini-4-hydrogen-medium', 'gemini-4-neon-medium']),
    'Models: Neon Medium → Hydrogen Medium',
  );
  assertEquals(
    formatSkippedQuotaMarkdown(['gemini-4-hydrogen-medium']),
    'Quota: skipped | Model: Hydrogen Medium',
  );
  assertEquals(formatSkippedQuotaMarkdown([]), 'Quota: skipped');
}

function testFormatQuotaMarkdownWithModels() {
  const currGemini = {
    groupName: 'Gemini Models',
    fiveHour: null,
    weekly: { remainingFraction: 0.9, resetTime: '2026-12-09T12:00:00Z' },
    measuredAt: '2026-12-05T12:00:00Z',
  };
  assertEquals(
    formatQuotaMarkdown(currGemini, null, ['gemini-4-neon-medium', 'gemini-4-hydrogen-medium']),
    'Quota: 90.0%, 4 d left, Neon Medium → Hydrogen Medium',
  );
  assertEquals(formatPauseTag(null), '');
  assertEquals(formatPauseTag(-1), '');
  assertEquals(formatPauseTag(3.45), 'Pausenzeit: 3.5 min');
  assertEquals(
    formatQuotaMarkdown(currGemini, null, ['gemini-4-neon-medium'], 3.45),
    'Quota: 90.0%, 4 d left, Pause 3.5m, Neon Medium',
  );
  assertEquals(formatContextTokensK(null), '');
  assertEquals(formatContextTokensK(0), '');
  assertEquals(formatContextTokensK(-100), '');
  assertEquals(formatContextTokensK(100000), '100k');
  assertEquals(formatContextTokensK(57152), '57k');
  assertEquals(formatContextTokensK(57552), '58k');
  assertEquals(
    formatQuotaMarkdown(currGemini, null, ['gemini-4-neon-medium'], 3.45, 100000),
    '100k!, Quota: 90.0%, 4 d left, Pause 3.5m, Neon Medium',
  );
  assertEquals(
    formatSkippedQuotaMarkdown(['gemini-4-hydrogen-medium'], 99600),
    '100k, Quota: skipped | Model: Hydrogen Medium',
  );
  assertEquals(formatContextPrefix(null), '');
  assertEquals(formatContextPrefix(70000), '70k');
  assertEquals(formatContextPrefix(105000), '105k!');
  assertEquals(
    formatContextPrefix({
      contextTokens: 70480,
      contextDeltaTokens: 13328,
      cacheHit: true,
      cacheHitPct: 96,
    }),
    '70k (+13k), hit 96%',
  );
  assertEquals(
    formatContextPrefix({
      contextTokens: 112000,
      contextDeltaTokens: 18000,
      cacheHit: false,
      cacheHitPct: 0,
    }),
    '112k! (+18k), miss',
  );
  assertEquals(
    formatContextPrefix({
      contextTokens: 42000,
      contextDeltaTokens: -60000,
      cacheHit: false,
      cacheHitPct: 0,
    }),
    '42k (-60k), miss',
  );
  assertEquals(
    formatContextPrefix({
      contextTokens: 57152,
      contextDeltaTokens: null,
      cacheHit: null,
      cacheHitPct: null,
    }),
    '57k',
  );
}

function testExtractModelEffortAndWarning() {
  assertEquals(extractModelEffort('gemini-4-neon-medium'), 'Medium');
  assertEquals(extractModelEffort('gemini-4-neon-high'), 'High');
  assertEquals(extractModelEffort('gemini-4-hydrogen-xhigh'), 'XHigh');
  assertEquals(extractModelEffort('gemini-helium-low'), 'Low');
  assertEquals(extractModelEffort('Gemini 4 Hydrogen (Low)'), 'Low');
  assertEquals(extractModelEffort('Gemini Neon (Medium)'), 'Medium');
  assertEquals(extractModelEffort('claude-sonnet-5-5-low'), 'Low');
  assertEquals(extractModelEffort('gpt-5-high'), 'High');
  assertEquals(extractModelEffort('Orchestrator (Neon)'), '');
  assertEquals(extractModelEffort('custom-model'), '');
  assertEquals(extractModelEffort(''), '');

  assertEquals(formatEffortWarning([]), '');
  assertEquals(formatEffortWarning(['gemini-4-neon-medium']), '');
  assertEquals(formatEffortWarning(['Orchestrator (Neon)']), '');
  assertEquals(
    formatEffortWarning(['gemini-4-neon-high']),
    '⚠️ Thinking: High (not Medium)',
  );
  assertEquals(
    formatEffortWarning(['gemini-helium-low']),
    '⚠️ Thinking: Low (not Medium)',
  );
  assertEquals(
    formatEffortWarning(['gemini-4-hydrogen-xhigh']),
    '⚠️ Thinking: XHigh (not Medium)',
  );
  assertEquals(
    formatEffortWarning(['gemini-4-neon-high', 'gemini-helium-low', 'gemini-4-neon-high']),
    '⚠️ Thinking: High, Low (not Medium)',
  );

  const currGemini = {
    groupName: 'Gemini Models',
    fiveHour: null,
    weekly: { remainingFraction: 0.9, resetTime: '2026-12-09T12:00:00Z' },
    measuredAt: '2026-12-05T12:00:00Z',
  };
  assertEquals(
    formatQuotaMarkdown(currGemini, null, ['gemini-4-neon-high']),
    '⚠️ Thinking: High (not Medium)\nQuota: 90.0%, 4 d left, Neon High',
  );
  assertEquals(
    formatSkippedQuotaMarkdown(['gemini-helium-low'], 50000),
    '⚠️ Thinking: Low (not Medium)\n50k, Quota: skipped | Model: Helium Low',
  );
}

export function runUsageFormatTests() {
  return runTests(import.meta.url, [
    testParseAndSelectQuotaGroup,
    testComputeBucketDeltaHandlesInitialNegativeZeroAndPositive,
    testFormatResetInDays,
    testFormatElapsedMinutes,
    testFormatQuotaMarkdownInitialDeltaPositiveAndThirdParty,
    testFormatShortModelNameAndModelsTag,
    testFormatQuotaMarkdownWithModels,
    testExtractModelEffortAndWarning,
  ]);
}
