import {
  computeQuotaPace,
  formatPaceStatusDot,
  formatPaceSuffix,
  formatPaceWarnings,
  recordRecentSample,
} from '../scripts/quota-pace.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

function testRecordRecentSamplePrunesAndCaps() {
  const state = {};
  const baseMs = new Date('2027-01-02T12:00:00Z').getTime();

  // Add an old sample (95m ago) that should be pruned
  state.recentSamples = {
    'Gemini Models': [
      {
        measuredAt: new Date(baseMs - 95 * 60_000).toISOString(),
        fiveHourRemaining: 0.9,
        fiveHourResetTime: '2027-01-02T15:30:00Z',
        weeklyRemaining: 0.85,
        weeklyResetTime: '2027-01-06T19:12:00Z',
      },
      {
        measuredAt: new Date(baseMs - 30 * 60_000).toISOString(),
        fiveHourRemaining: 0.65,
        fiveHourResetTime: '2027-01-02T15:30:00Z',
        weeklyRemaining: 0.82,
        weeklyResetTime: '2027-01-06T19:12:00Z',
      },
    ],
  };

  recordRecentSample(state, {
    groupName: 'Gemini Models',
    measuredAt: new Date(baseMs).toISOString(),
    fiveHour: { remainingFraction: 0.5, resetTime: '2027-01-02T15:30:00Z' },
    weekly: { remainingFraction: 0.81, resetTime: '2027-01-06T19:12:00Z' },
  });

  assertEquals(state.recentSamples['Gemini Models'].length, 2, 'Prunes samples older than 90m');

  // Verify cap of 60 entries
  for (let i = 1; i <= 65; i += 1) {
    recordRecentSample(state, {
      groupName: 'Gemini Models',
      measuredAt: new Date(baseMs + i * 1000).toISOString(),
      fiveHour: { remainingFraction: 0.5, resetTime: '2027-01-02T15:30:00Z' },
      weekly: { remainingFraction: 0.81, resetTime: '2027-01-06T19:12:00Z' },
    });
  }
  assertEquals(state.recentSamples['Gemini Models'].length, 60, 'Caps samples at 60');
}

function testSurplusGreenIndicator() {
  const snap = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.81, resetTime: '2027-01-06T19:12:00Z' },
    fiveHour: { remainingFraction: 0.5, resetTime: '2027-01-02T15:30:00Z' },
  };
  const pace = computeQuotaPace(snap, []);
  assertEquals(pace.weeklyRatePerDay, 19);
  assertEquals(pace.fiveHourRatePerHour, 14);
  assertEquals(pace.hasSurplus, true);
  assertEquals(pace.fiveHourWarning, '');
  assertEquals(pace.weeklyWarning, '');
  assertEquals(formatPaceStatusDot(pace), '🟢');
  assertEquals(formatPaceSuffix(pace), '19%/d 14%/h');

  const endOfWeekSnap = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.28, resetTime: '2027-01-03T06:00:00Z' },
    fiveHour: { remainingFraction: 0.8, resetTime: '2027-01-02T16:00:00Z' },
  };
  const endPace = computeQuotaPace(endOfWeekSnap, []);
  assertEquals(endPace.hasSurplus, true, 'Shows green when <1d left with >=25% weekly');
}

function testFiveHourBurnRateEtaWarningSuppressesGreen() {
  const snap = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.81, resetTime: '2027-01-06T19:12:00Z' },
    fiveHour: { remainingFraction: 0.5, resetTime: '2027-01-02T15:30:00Z' },
  };
  const recent = [
    {
      measuredAt: '2027-01-02T11:30:00Z',
      fiveHourRemaining: 0.65,
      fiveHourResetTime: '2027-01-02T15:30:00Z',
    },
  ];
  const pace = computeQuotaPace(snap, recent);
  assertEquals(
    pace.fiveHourWarning,
    '⚠️ 5h: leer in ~1.7h bei 30%/h (Reset 3.5h)',
  );
  assertEquals(pace.hasSurplus, false, 'Warning suppresses green surplus indicator');
  assertEquals(formatPaceStatusDot(pace), '🔴');
  assertEquals(formatPaceSuffix(pace), '19%/d 14%/h');
  assertEquals(formatPaceWarnings(pace), [
    '⚠️ 5h: leer in ~1.7h bei 30%/h (Reset 3.5h)',
  ]);
}

function testBurnRateIgnoresTooRecentOrDifferentCycleSamples() {
  const snap = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.81, resetTime: '2027-01-06T19:12:00Z' },
    fiveHour: { remainingFraction: 0.5, resetTime: '2027-01-02T15:30:00Z' },
  };
  const tooRecent = [
    {
      measuredAt: '2027-01-02T11:50:00Z', // 10m ago (<15m)
      fiveHourRemaining: 0.7,
      fiveHourResetTime: '2027-01-02T15:30:00Z',
    },
  ];
  assertEquals(computeQuotaPace(snap, tooRecent).fiveHourWarning, '');

  const diffCycle = [
    {
      measuredAt: '2027-01-02T11:30:00Z',
      fiveHourRemaining: 0.7,
      fiveHourResetTime: '2027-01-02T14:00:00Z', // different cycle
    },
  ];
  assertEquals(computeQuotaPace(snap, diffCycle).fiveHourWarning, '');
}

function testFiveHourLowFallbackAndWeeklyWarningAndTinyHours() {
  const lowFive = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.8, resetTime: '2027-01-06T19:12:00Z' },
    fiveHour: { remainingFraction: 0.2, resetTime: '2027-01-02T14:30:00Z' },
  };
  assertEquals(
    computeQuotaPace(lowFive, []).fiveHourWarning,
    '⚠️ 5h: nur noch 20% für 2.5h (8%/h)',
  );

  const behindWeekly = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.4, resetTime: '2027-01-06T19:12:00Z' },
    fiveHour: { remainingFraction: 0.8, resetTime: '2027-01-02T15:30:00Z' },
  };
  const weeklyPace = computeQuotaPace(behindWeekly, []);
  assertEquals(weeklyPace.weeklyWarning, '⚠️ Woche: -21% hinter Soll (9%/d)');
  assertEquals(weeklyPace.hasSurplus, false);
  assertEquals(formatPaceStatusDot(weeklyPace), '🔴');

  const tinyHours = {
    groupName: 'Gemini Models',
    measuredAt: '2027-01-02T12:00:00Z',
    weekly: { remainingFraction: 0.5, resetTime: '2027-01-06T12:00:00Z' },
    fiveHour: { remainingFraction: 0.3, resetTime: '2027-01-02T12:06:00Z' }, // 0.1h
  };
  const tinyPace = computeQuotaPace(tinyHours, []);
  assertEquals(tinyPace.fiveHourRatePerHour, null, 'Omits %/h when <0.2h left');
  assertEquals(formatPaceSuffix(tinyPace), '13%/d');
}

export function runQuotaPaceTests() {
  return runTests(import.meta.url, [
    testRecordRecentSamplePrunesAndCaps,
    testSurplusGreenIndicator,
    testFiveHourBurnRateEtaWarningSuppressesGreen,
    testBurnRateIgnoresTooRecentOrDifferentCycleSamples,
    testFiveHourLowFallbackAndWeeklyWarningAndTinyHours,
  ]);
}
