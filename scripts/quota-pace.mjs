const MAX_RECENT_SAMPLES = 60;
const SAMPLE_MAX_AGE_MS = 90 * 60_000;
const BURN_MIN_AGE_MS = 15 * 60_000;
const BURN_MAX_AGE_MS = 60 * 60_000;
const RESET_JITTER_TOLERANCE_MS = 10 * 60_000;

function parseTimeMs(iso) {
  if (typeof iso !== 'string' || !iso.trim()) {
    return null;
  }
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function diffHours(resetTimeIso, measuredAtIso) {
  const resetMs = parseTimeMs(resetTimeIso);
  const measuredMs = measuredAtIso ? parseTimeMs(measuredAtIso) : Date.now();
  if (resetMs === null || measuredMs === null) {
    return null;
  }
  const diffMs = resetMs - measuredMs;
  return diffMs > 0 ? diffMs / 3_600_000 : null;
}

function isSameResetCycle(sampleResetIso, currResetIso) {
  const sampleMs = parseTimeMs(sampleResetIso);
  const currMs = parseTimeMs(currResetIso);
  if (sampleMs === null && currMs === null) {
    return true;
  }
  if (sampleMs === null || currMs === null) {
    return false;
  }
  return Math.abs(sampleMs - currMs) <= RESET_JITTER_TOLERANCE_MS;
}

/**
 * Appends a compact sample for 5h burn-rate tracking and prunes entries older than 90m.
 */
export function recordRecentSample(state, currSnapshot) {
  const groupName = currSnapshot?.groupName;
  if (!state || typeof state !== 'object' || !groupName) {
    return;
  }
  if (!state.recentSamples || typeof state.recentSamples !== 'object') {
    state.recentSamples = {};
  }
  const existing = Array.isArray(state.recentSamples[groupName])
    ? state.recentSamples[groupName]
    : [];

  const currMs = parseTimeMs(currSnapshot.measuredAt);
  const entry = {
    measuredAt: currSnapshot.measuredAt ?? '',
    fiveHourRemaining:
      typeof currSnapshot.fiveHour?.remainingFraction === 'number'
        ? currSnapshot.fiveHour.remainingFraction
        : null,
    fiveHourResetTime: currSnapshot.fiveHour?.resetTime ?? '',
    weeklyRemaining:
      typeof currSnapshot.weekly?.remainingFraction === 'number'
        ? currSnapshot.weekly.remainingFraction
        : null,
    weeklyResetTime: currSnapshot.weekly?.resetTime ?? '',
  };

  const next = existing.filter((sample) => {
    const sampleMs = parseTimeMs(sample?.measuredAt);
    if (currMs === null || sampleMs === null) {
      return true;
    }
    return currMs - sampleMs <= SAMPLE_MAX_AGE_MS && currMs >= sampleMs;
  });
  next.push(entry);

  state.recentSamples[groupName] =
    next.length > MAX_RECENT_SAMPLES
      ? next.slice(next.length - MAX_RECENT_SAMPLES)
      : next;
}

function findBurnBaselineSample(recentSamples, currSnapshot) {
  const currMs = parseTimeMs(currSnapshot?.measuredAt);
  const currRemaining = currSnapshot?.fiveHour?.remainingFraction;
  if (
    !Array.isArray(recentSamples) ||
    currMs === null ||
    typeof currRemaining !== 'number'
  ) {
    return null;
  }
  const currReset = currSnapshot?.fiveHour?.resetTime ?? '';
  let oldest = null;
  let oldestMs = Infinity;

  for (const sample of recentSamples) {
    if (!sample || typeof sample.fiveHourRemaining !== 'number') {
      continue;
    }
    const sampleMs = parseTimeMs(sample.measuredAt);
    if (sampleMs === null) {
      continue;
    }
    const ageMs = currMs - sampleMs;
    if (ageMs < BURN_MIN_AGE_MS || ageMs > BURN_MAX_AGE_MS) {
      continue;
    }
    if (!isSameResetCycle(sample.fiveHourResetTime ?? '', currReset)) {
      continue;
    }
    if (sample.fiveHourRemaining < currRemaining) {
      continue;
    }
    if (sampleMs < oldestMs) {
      oldestMs = sampleMs;
      oldest = { sample, elapsedHours: ageMs / 3_600_000 };
    }
  }
  return oldest;
}

/**
 * Computes remaining budget rates (%/d, %/h), surplus status, and 5h/weekly warnings.
 */
export function computeQuotaPace(currSnapshot, recentSamples = []) {
  const measuredAt = currSnapshot?.measuredAt ?? '';

  const weeklyFraction = currSnapshot?.weekly?.remainingFraction;
  const weeklyPct = typeof weeklyFraction === 'number' ? weeklyFraction * 100 : null;
  const weeklyHoursLeft = diffHours(currSnapshot?.weekly?.resetTime ?? '', measuredAt);
  const daysLeft = weeklyHoursLeft !== null ? weeklyHoursLeft / 24 : null;
  const weeklyRatePerDay =
    weeklyPct !== null && daysLeft !== null && daysLeft >= 0.2
      ? Math.min(100, Math.round(weeklyPct / daysLeft))
      : null;
  const expectedWeeklyPct = daysLeft !== null ? (daysLeft / 7) * 100 : null;
  const weeklySurplusPp =
    weeklyPct !== null && expectedWeeklyPct !== null
      ? weeklyPct - expectedWeeklyPct
      : null;
  const weeklyWarning =
    daysLeft !== null &&
    daysLeft > 0.5 &&
    weeklySurplusPp !== null &&
    weeklySurplusPp < -15
      ? `⚠️ Woche: ${Math.round(weeklySurplusPp)}% hinter Soll (${Math.round(weeklyPct / daysLeft)}%/d)`
      : '';

  const fiveHourFraction = currSnapshot?.fiveHour?.remainingFraction;
  const fiveHourPct =
    typeof fiveHourFraction === 'number' ? fiveHourFraction * 100 : null;
  const hoursLeft = diffHours(currSnapshot?.fiveHour?.resetTime ?? '', measuredAt);
  const fiveHourRatePerHour =
    fiveHourPct !== null && hoursLeft !== null && hoursLeft >= 0.2
      ? Math.min(100, Math.round(fiveHourPct / hoursLeft))
      : null;

  let fiveHourWarning = '';
  if (fiveHourPct !== null && hoursLeft !== null && hoursLeft > 0.1) {
    const baseline = findBurnBaselineSample(recentSamples, currSnapshot);
    if (baseline) {
      const consumedPct = (baseline.sample.fiveHourRemaining - fiveHourFraction) * 100;
      const burnRatePerHour = consumedPct / baseline.elapsedHours;
      if (burnRatePerHour > 1 && fiveHourPct < 75) {
        const etaHours = fiveHourPct / burnRatePerHour;
        if (etaHours < hoursLeft * 0.9) {
          fiveHourWarning = `⚠️ 5h: leer in ~${etaHours.toFixed(1)}h bei ${Math.round(burnRatePerHour)}%/h (Reset ${hoursLeft.toFixed(1)}h)`;
        }
      }
    }
    if (
      !fiveHourWarning &&
      ((fiveHourPct < 25 && hoursLeft > 1.0) ||
        (fiveHourPct <= 5 && hoursLeft > 0.25))
    ) {
      fiveHourWarning = `⚠️ 5h: nur noch ${Math.round(fiveHourPct)}% für ${hoursLeft.toFixed(1)}h (${Math.round(fiveHourPct / hoursLeft)}%/h)`;
    }
  }

  const hasSurplus =
    !fiveHourWarning &&
    !weeklyWarning &&
    weeklySurplusPp !== null &&
    (weeklySurplusPp >= 15 ||
      (daysLeft !== null && daysLeft <= 1.0 && daysLeft > 0 && weeklyPct >= 25));

  return {
    weeklyRatePerDay,
    fiveHourRatePerHour,
    fiveHourWarning,
    weeklyWarning,
    hasSurplus,
  };
}

/**
 * Returns the leading status dot ('🟢' on surplus, '🔴' on pace warning, else '').
 */
export function formatPaceStatusDot(pace) {
  if (!pace || typeof pace !== 'object') {
    return '';
  }
  if (pace.fiveHourWarning || pace.weeklyWarning) {
    return '🔴';
  }
  if (pace.hasSurplus) {
    return '🟢';
  }
  return '';
}

/**
 * Formats the compact rate suffix (e.g. "19%/d 14%/h" or "19%/d").
 */
export function formatPaceSuffix(pace) {
  if (!pace || typeof pace !== 'object') {
    return '';
  }
  const rates = [];
  if (pace.weeklyRatePerDay !== null && pace.weeklyRatePerDay !== undefined) {
    rates.push(`${pace.weeklyRatePerDay}%/d`);
  }
  if (pace.fiveHourRatePerHour !== null && pace.fiveHourRatePerHour !== undefined) {
    rates.push(`${pace.fiveHourRatePerHour}%/h`);
  }
  return rates.join(' ');
}

/**
 * Returns non-empty warning lines for 5h and weekly pace.
 */
export function formatPaceWarnings(pace) {
  if (!pace || typeof pace !== 'object') {
    return [];
  }
  return [pace.fiveHourWarning, pace.weeklyWarning].filter(Boolean);
}
