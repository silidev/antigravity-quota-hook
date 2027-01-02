import {
  computeQuotaPace,
  formatPaceStatusDot,
  formatPaceSuffix,
  formatPaceWarnings,
} from './quota-pace.mjs';

/**
 * Parses the JSON stdout of `agy usage --json` and returns the quota groups array.
 */
export function parseUsageJson(rawStdout) {
  let parsed;
  try {
    parsed = JSON.parse(rawStdout);
  } catch (err) {
    throw new Error(`Invalid JSON from agy usage: ${err.message}`);
  }

  const groups = parsed?.command?.data?.groups;
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new Error('No quota groups found in agy usage output.');
  }
  return groups;
}

/**
 * Selects the quota group matching the active model name.
 */
export function selectQuotaGroup(groups, modelName) {
  if (!Array.isArray(groups) || groups.length === 0) {
    return null;
  }

  const wantsThirdParty =
    typeof modelName === 'string' && /claude|gpt/i.test(modelName);

  if (wantsThirdParty) {
    const thirdPartyGroup = groups.find(
      (g) =>
        /claude|gpt/i.test(g?.name ?? '') ||
        (Array.isArray(g?.buckets) &&
          g.buckets.some((b) => /^3p-/i.test(b?.id ?? ''))),
    );
    if (thirdPartyGroup) {
      return thirdPartyGroup;
    }
  }

  const geminiGroup = groups.find(
    (g) =>
      /gemini/i.test(g?.name ?? '') ||
      (Array.isArray(g?.buckets) &&
        g.buckets.some((b) => /^gemini-/i.test(b?.id ?? ''))),
  );
  return geminiGroup ?? groups[0];
}

function normalizeBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') {
    return null;
  }
  return {
    remainingFraction:
      typeof bucket.remaining_fraction === 'number'
        ? bucket.remaining_fraction
        : null,
    resetTime: typeof bucket.reset_time === 'string' ? bucket.reset_time : '',
  };
}

/**
 * Builds a compact snapshot for a single quota group.
 */
export function extractGroupSnapshot(group, measuredAtIso) {
  const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
  const fiveHourBucket = buckets.find((b) => b?.window === '5h') ?? null;
  const weeklyBucket = buckets.find((b) => b?.window === 'weekly') ?? null;

  return {
    groupName: typeof group?.name === 'string' ? group.name : 'Unknown',
    fiveHour: normalizeBucket(fiveHourBucket),
    weekly: normalizeBucket(weeklyBucket),
    measuredAt: measuredAtIso,
  };
}

/**
 * Computes the signed percentage-point delta between previous and current buckets.
 */
export function computeBucketDelta(prevBucket, currBucket) {
  if (!currBucket || typeof currBucket.remainingFraction !== 'number') {
    return { kind: 'missing' };
  }
  if (!prevBucket || typeof prevBucket.remainingFraction !== 'number') {
    return { kind: 'initial' };
  }

  const deltaPp =
    (currBucket.remainingFraction - prevBucket.remainingFraction) * 100;
  return { kind: 'delta', deltaPp };
}

/**
 * Formats a percentage with one decimal place (e.g. 88.9%).
 */
export function formatPercent(percentNumber) {
  return `${percentNumber.toFixed(1)}%`;
}

/**
 * Formats a signed percentage-point delta with one decimal place (e.g. -1.1pp, +2.0pp, 0.0pp).
 */
export function formatDeltaPp(deltaPp) {
  const rounded = Math.round(deltaPp * 10) / 10;
  if (rounded === 0) {
    return '0.0pp';
  }
  const formatted = Math.abs(rounded).toFixed(1);
  return rounded > 0 ? `+${formatted}pp` : `-${formatted}pp`;
}

/**
 * Formats the elapsed duration between two ISO timestamps in minutes with one decimal place.
 */
export function formatElapsedMinutes(prevIso, currIso) {
  if (
    typeof prevIso !== 'string' ||
    !prevIso.trim() ||
    typeof currIso !== 'string' ||
    !currIso.trim()
  ) {
    return '';
  }
  const prevDate = new Date(prevIso);
  const currDate = new Date(currIso);
  if (Number.isNaN(prevDate.getTime()) || Number.isNaN(currDate.getTime())) {
    return '';
  }
  const diffMs = currDate.getTime() - prevDate.getTime();
  if (diffMs < 0) {
    return '';
  }
  const minutes = diffMs / 60_000;
  return `${minutes.toFixed(1)} min`;
}

function formatWeeklyPart(prevBucket, currBucket) {
  const delta = computeBucketDelta(prevBucket, currBucket);
  if (delta.kind === 'missing') {
    return 'N/A';
  }

  const remainingText = formatPercent(currBucket.remainingFraction * 100);
  if (delta.kind === 'delta') {
    return `${remainingText}, ${formatDeltaPp(delta.deltaPp)}`;
  }
  return remainingText;
}

/**
 * Formats the " Resets in X days." suffix from resetTime and measuredAt.
 * Returns "" when resetTime is missing, invalid, or in the past.
 */
export function formatResetInDays(resetTimeIso, measuredAtIso) {
  if (typeof resetTimeIso !== 'string' || !resetTimeIso.trim()) {
    return '';
  }
  const resetDate = new Date(resetTimeIso);
  const measuredDate = measuredAtIso ? new Date(measuredAtIso) : new Date();
  if (Number.isNaN(resetDate.getTime()) || Number.isNaN(measuredDate.getTime())) {
    return '';
  }

  const diffMs = resetDate.getTime() - measuredDate.getTime();
  if (diffMs <= 0) {
    return '';
  }

  const exactDays = diffMs / 86_400_000;
  const roundedTenths = Math.round(exactDays * 10) / 10;
  if (roundedTenths < 3) {
    if (roundedTenths === 0) {
      return ' Resets in <0.1 days.';
    }
    return ` Resets in ${roundedTenths.toFixed(1)} days.`;
  }
  const days = Math.round(exactDays);
  return ` Resets in ${days} days.`;
}

const EFFORT_LABELS = {
  xhigh: 'XHigh',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

function capitalizeWord(word) {
  return word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : '';
}

function formatEffort(rawEffort) {
  return EFFORT_LABELS[rawEffort.toLowerCase()] ?? capitalizeWord(rawEffort);
}

const EFFORT_SUFFIX_RE = /(?:[\s-(]+)(xhigh|high|medium|low)\)?$/i;

/**
 * Extracts normalized thinking effort ('Low', 'Medium', 'High', 'XHigh')
 * from a model ID or display name, or '' when none is present.
 */
export function extractModelEffort(modelId) {
  if (typeof modelId !== 'string') {
    return '';
  }
  const trimmed = modelId.trim();
  if (!trimmed) {
    return '';
  }
  const match = trimmed.match(EFFORT_SUFFIX_RE);
  return match ? formatEffort(match[1]) : '';
}

/**
 * Builds a warning line when any turn model used a non-Medium thinking effort
 * (Low, High, XHigh), or '' when all detected efforts are Medium or absent.
 */
export function formatEffortWarning(turnModels = []) {
  if (!Array.isArray(turnModels) || turnModels.length === 0) {
    return '';
  }
  const nonMediumEfforts = [];
  for (const model of turnModels) {
    const effort = extractModelEffort(model);
    if (effort && effort !== 'Medium' && !nonMediumEfforts.includes(effort)) {
      nonMediumEfforts.push(effort);
    }
  }
  if (nonMediumEfforts.length === 0) {
    return '';
  }
  return `⚠️ Thinking: ${nonMediumEfforts.join(', ')} (not Medium)`;
}

/**
 * Formats a model ID or display name into a compact short label.
 */
export function formatShortModelName(modelId) {
  if (typeof modelId !== 'string') {
    return '';
  }
  const trimmed = modelId.trim();
  if (!trimmed) {
    return '';
  }

  const geminiIdMatch = trimmed.match(/^gemini-\d+-([a-z0-9]+)-(xhigh|high|medium|low)$/i);
  if (geminiIdMatch) {
    return `${capitalizeWord(geminiIdMatch[1])} ${formatEffort(geminiIdMatch[2])}`;
  }

  const geminiDisplayMatch = trimmed.match(/^Gemini\s+\d+\s+([A-Za-z0-9]+)\s*\((XHigh|High|Medium|Low)\)$/i);
  if (geminiDisplayMatch) {
    return `${capitalizeWord(geminiDisplayMatch[1])} ${formatEffort(geminiDisplayMatch[2])}`;
  }

  const claudeMatch = trimmed.match(/^claude-([a-z0-9]+)-(\d+)-(\d+)-(xhigh|high|medium|low)$/i);
  if (claudeMatch) {
    return `Claude ${capitalizeWord(claudeMatch[1])} ${claudeMatch[2]}.${claudeMatch[3]} ${formatEffort(claudeMatch[4])}`;
  }

  const gptMatch = trimmed.match(/^gpt-(\d+(?:[.-]\d+)*)-(xhigh|high|medium|low)$/i);
  if (gptMatch) {
    return `GPT-${gptMatch[1]} ${formatEffort(gptMatch[2])}`;
  }

  const geminiLoose = trimmed.match(/^gemini[\s-]+(?:\d+[\s-]+)?([a-z][a-z0-9]*)[\s-]+\(?(xhigh|high|medium|low)\)?$/i);
  if (geminiLoose) {
    return `${capitalizeWord(geminiLoose[1])} ${formatEffort(geminiLoose[2])}`;
  }

  return trimmed.replace(/^gemini[\s-]+/i, '');
}

/**
 * Formats deduplicated turn models as "Model: X" or "Models: X → Y".
 */
export function formatModelsTag(turnModels = []) {
  if (!Array.isArray(turnModels) || turnModels.length === 0) {
    return '';
  }

  const labels = [];
  const seen = new Set();
  for (const model of turnModels) {
    const shortName = formatShortModelName(model);
    if (shortName && !seen.has(shortName)) {
      seen.add(shortName);
      labels.push(shortName);
    }
  }

  if (labels.length === 0) {
    return '';
  }
  const prefix = labels.length === 1 ? 'Model' : 'Models';
  return `${prefix}: ${labels.join(' → ')}`;
}

/**
 * Formats the per-conversation idle gap ("Pausenzeit") tag for the chat quota line.
 */
export function formatPauseTag(idleGapMin) {
  if (typeof idleGapMin !== 'number' || !Number.isFinite(idleGapMin) || idleGapMin < 0) {
    return '';
  }
  return `Pausenzeit: ${idleGapMin.toFixed(1)} min`;
}

/**
 * Compact "5 d left" / "2.5 d left" / "<0.1 d left" from resetTime.
 */
function formatDaysLeft(resetTimeIso, measuredAtIso) {
  const m = formatResetInDays(resetTimeIso, measuredAtIso).match(/Resets in (<?[\d.]+) days\./);
  return m ? `${m[1]} d left` : '';
}

export const CONTEXT_WARN_TOKENS = 100_000;

/**
 * Formats a token count as rounded whole thousands with a `k` suffix (e.g. 100000 -> "100k").
 */
export function formatContextTokensK(contextTokens) {
  if (typeof contextTokens !== 'number' || !Number.isFinite(contextTokens) || contextTokens <= 0) {
    return '';
  }
  return `${Math.round(contextTokens / 1000)}k`;
}

/**
 * Formats the leading context prefix (e.g. "70k", "105k! (+12k), miss", "70k (+5k), hit 96%").
 * Accepts either a raw token count or a TurnContextInfo object.
 */
export function formatContextPrefix(contextInfo) {
  if (typeof contextInfo === 'number') {
    const base = formatContextTokensK(contextInfo);
    if (!base) {
      return '';
    }
    return contextInfo >= CONTEXT_WARN_TOKENS ? `${base}!` : base;
  }
  if (!contextInfo || typeof contextInfo !== 'object') {
    return '';
  }
  const base = formatContextTokensK(contextInfo.contextTokens);
  if (!base) {
    return '';
  }

  let sizePart =
    contextInfo.contextTokens >= CONTEXT_WARN_TOKENS ? `${base}!` : base;

  if (
    typeof contextInfo.contextDeltaTokens === 'number' &&
    Number.isFinite(contextInfo.contextDeltaTokens)
  ) {
    const deltaK = Math.round(contextInfo.contextDeltaTokens / 1000);
    if (deltaK > 0) {
      sizePart += ` (+${deltaK}k)`;
    } else if (deltaK < 0) {
      sizePart += ` (${deltaK}k)`;
    }
  }

  const parts = [sizePart];
  if (contextInfo.cacheHit === false) {
    parts.push('miss');
  } else if (contextInfo.cacheHit === true) {
    const pct =
      typeof contextInfo.cacheHitPct === 'number' &&
      Number.isFinite(contextInfo.cacheHitPct)
        ? ` ${contextInfo.cacheHitPct}%`
        : '';
    parts.push(`hit${pct}`);
  }

  return parts.join(', ');
}

/**
 * Compact days left (e.g. "4.3d", "4.0d", "<0.1d") from resetTime and measuredAt.
 */
export function formatCompactDays(resetTimeIso, measuredAtIso) {
  if (typeof resetTimeIso !== 'string' || !resetTimeIso.trim()) {
    return '';
  }
  const resetDate = new Date(resetTimeIso);
  const measuredDate = measuredAtIso ? new Date(measuredAtIso) : new Date();
  if (Number.isNaN(resetDate.getTime()) || Number.isNaN(measuredDate.getTime())) {
    return '';
  }
  const diffMs = resetDate.getTime() - measuredDate.getTime();
  if (diffMs <= 0) {
    return '';
  }
  const roundedTenths = Math.round((diffMs / 86_400_000) * 10) / 10;
  return roundedTenths === 0 ? '<0.1d' : `${roundedTenths.toFixed(1)}d`;
}

/**
 * Compact hours left (e.g. "3.5h", "<0.1h") from resetTime and measuredAt.
 */
export function formatCompactHours(resetTimeIso, measuredAtIso) {
  if (typeof resetTimeIso !== 'string' || !resetTimeIso.trim()) {
    return '';
  }
  const resetDate = new Date(resetTimeIso);
  const measuredDate = measuredAtIso ? new Date(measuredAtIso) : new Date();
  if (Number.isNaN(resetDate.getTime()) || Number.isNaN(measuredDate.getTime())) {
    return '';
  }
  const diffMs = resetDate.getTime() - measuredDate.getTime();
  if (diffMs <= 0) {
    return '';
  }
  const roundedTenths = Math.round((diffMs / 3_600_000) * 10) / 10;
  return roundedTenths === 0 ? '<0.1h' : `${roundedTenths.toFixed(1)}h`;
}

/**
 * Compact delta in percentage points: omits '-' for consumption, keeps '+' for refill/reset.
 */
export function formatCompactDeltaPp(deltaPp) {
  const rounded = Math.round(deltaPp * 10) / 10;
  if (rounded === 0) {
    return '0.0pp';
  }
  const formatted = Math.abs(rounded).toFixed(1);
  return rounded > 0 ? `+${formatted}pp` : `${formatted}pp`;
}

const COMPACT_EFFORT_MAP = {
  low: 'l',
  medium: 'm',
  high: 'h',
  xhigh: 'x',
};

const COMPACT_FAMILY_MAP = {
  neon: 'N',
  carbon: 'C',
  helium: 'H',
  hydrogen: 'Hy',
  opus: 'Op',
  sonnet: 'So',
  haiku: 'Ha',
};

/**
 * Formats a model ID or display name into a super-compact code (e.g. "Nm", "Hym", "Hel", "Som", "ON").
 */
export function formatCompactModelCode(modelId) {
  if (typeof modelId !== 'string') {
    return '';
  }
  const trimmed = modelId.trim();
  if (!trimmed) {
    return '';
  }

  const orchMatch = trimmed.match(/^orchestrator(?:\s*\(([a-z]+)\))?$/i);
  if (orchMatch) {
    const sub = orchMatch[1]?.toLowerCase();
    if (sub === 'neon') return 'ON';
    if (sub === 'carbon') return 'OC';
    return 'O';
  }

  const shortName = formatShortModelName(trimmed);
  const familyMatch = shortName.match(/^(?:Claude\s+)?(Neon|Carbon|Helium|Hydrogen|Opus|Sonnet|Haiku)(?:\s+[\d.]+)?\s+(XHigh|High|Medium|Low)$/i);
  if (familyMatch) {
    const familyCode = COMPACT_FAMILY_MAP[familyMatch[1].toLowerCase()];
    const effortLetter = COMPACT_EFFORT_MAP[familyMatch[2].toLowerCase()];
    if (familyCode && effortLetter) {
      return `${familyCode}${effortLetter}`;
    }
  }

  const gptMatch = shortName.match(/^GPT-(\d+(?:[.-]\d+)*)\s+(XHigh|High|Medium|Low)$/i);
  if (gptMatch) {
    const effortLetter = COMPACT_EFFORT_MAP[gptMatch[2].toLowerCase()];
    if (effortLetter) {
      return `G${gptMatch[1]}${effortLetter}`;
    }
  }

  return shortName;
}

function formatBucketCompact(bucket, measuredAtIso, unit) {
  if (!bucket || typeof bucket.remainingFraction !== 'number') {
    return '';
  }
  const pct = `${Math.round(bucket.remainingFraction * 100)}%`;
  const timeLeft =
    unit === 'd'
      ? formatCompactDays(bucket.resetTime, measuredAtIso)
      : formatCompactHours(bucket.resetTime, measuredAtIso);
  return timeLeft ? `${pct} ${timeLeft}` : pct;
}

/**
 * Builds the ultra-compact single-line chat quota message, e.g.
 * "🟢 45k, 81% 4.3d, 50% 3.5h, 0.2pp Nm, 19%/d 14%/h".
 */
export function formatQuotaMarkdown(
  currSnapshot,
  prevSnapshot,
  turnModels = [],
  _idleGapMin = null,
  contextInfo = null,
  recentSamples = [],
) {
  const contextTokens =
    typeof contextInfo === 'number' ? contextInfo : contextInfo?.contextTokens;
  const contextBase = formatContextTokensK(contextTokens);
  const contextPart = contextBase
    ? contextTokens >= CONTEXT_WARN_TOKENS
      ? `${contextBase}!`
      : contextBase
    : '';

  const weeklyPart =
    formatBucketCompact(currSnapshot?.weekly, currSnapshot?.measuredAt, 'd') || 'N/A';
  const fiveHourPart = formatBucketCompact(
    currSnapshot?.fiveHour,
    currSnapshot?.measuredAt,
    'h',
  );

  const delta = computeBucketDelta(
    prevSnapshot?.weekly ?? null,
    currSnapshot?.weekly ?? null,
  );
  const deltaText = delta.kind === 'delta' ? formatCompactDeltaPp(delta.deltaPp) : '';

  const modelCodes = [];
  for (const model of Array.isArray(turnModels) ? turnModels : []) {
    const code = formatCompactModelCode(model);
    if (code && !modelCodes.includes(code)) {
      modelCodes.push(code);
    }
  }
  const modelsText = modelCodes.join('→');
  const tailPart = [deltaText, modelsText].filter(Boolean).join(' ');

  const pace = computeQuotaPace(currSnapshot, recentSamples);
  const statusDot = formatPaceStatusDot(pace);
  const paceSuffix = formatPaceSuffix(pace);

  const baseLine = [contextPart, weeklyPart, fiveHourPart, tailPart, paceSuffix]
    .filter(Boolean)
    .join(', ');
  const quotaLine = statusDot && baseLine ? `${statusDot} ${baseLine}` : statusDot || baseLine;
  const warnings = [
    formatEffortWarning(turnModels),
    ...formatPaceWarnings(pace),
  ].filter(Boolean);
  return warnings.length > 0 ? `${warnings.join('\n')}\n${quotaLine}` : quotaLine;
}
/**
 * Builds the chat message for turns that ran only skipped models.
 */
export function formatSkippedQuotaMarkdown(turnModels = [], contextInfo = null) {
  const modelsTag = formatModelsTag(turnModels);
  const line = modelsTag ? `Quota: skipped | ${modelsTag}` : 'Quota: skipped';
  const contextTag = formatContextPrefix(contextInfo);
  const quotaLine = contextTag ? `${contextTag}, ${line}` : line;
  const effortWarning = formatEffortWarning(turnModels);
  return effortWarning ? `${effortWarning}\n${quotaLine}` : quotaLine;
}
