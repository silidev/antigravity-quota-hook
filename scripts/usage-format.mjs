/**
 * Parst die JSON-Ausgabe von `agy usage --json` und extrahiert die Quota-Gruppen.
 */
export function parseUsageJson(rawStdout) {
  let parsed;
  try {
    parsed = JSON.parse(rawStdout);
  } catch (err) {
    throw new Error(`Ungültiges JSON von agy usage: ${err.message}`);
  }

  const groups = parsed?.command?.data?.groups;
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new Error('Keine Quota-Gruppen in der Ausgabe von agy usage gefunden.');
  }
  return groups;
}

/**
 * Wählt anhand des aktiven Modellnamens die passende Quota-Gruppe aus.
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
 * Erstellt einen kompakten Mess-Snapshot für eine Quota-Gruppe.
 */
export function extractGroupSnapshot(group, measuredAtIso) {
  const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
  const fiveHourBucket = buckets.find((b) => b?.window === '5h') ?? null;
  const weeklyBucket = buckets.find((b) => b?.window === 'weekly') ?? null;

  return {
    groupName: typeof group?.name === 'string' ? group.name : 'Unbekannt',
    fiveHour: normalizeBucket(fiveHourBucket),
    weekly: normalizeBucket(weeklyBucket),
    measuredAt: measuredAtIso,
  };
}

/**
 * Berechnet die Veränderung zwischen vorherigem und aktuellem Quota-Bucket.
 */
export function computeBucketDelta(prevBucket, currBucket) {
  if (!currBucket || typeof currBucket.remainingFraction !== 'number') {
    return { kind: 'missing' };
  }
  if (!prevBucket || typeof prevBucket.remainingFraction !== 'number') {
    return { kind: 'initial' };
  }

  const resetTimeChanged =
    Boolean(prevBucket.resetTime) &&
    Boolean(currBucket.resetTime) &&
    prevBucket.resetTime !== currBucket.resetTime;
  const remainingIncreased =
    currBucket.remainingFraction > prevBucket.remainingFraction + 1e-6;

  if (resetTimeChanged || remainingIncreased) {
    return { kind: 'reset' };
  }

  const usedPercent = Math.max(
    0,
    (prevBucket.remainingFraction - currBucket.remainingFraction) * 100,
  );
  return { kind: 'delta', usedPercent };
}

/**
 * Formatiert eine Prozentzahl im deutschen Format mit zwei Nachkommastellen.
 */
export function formatPercentDe(percentNumber) {
  return `${percentNumber.toFixed(2).replace('.', ',')} %`;
}

/**
 * Formatiert einen ISO-Zeitstempel als lokale Uhrzeit (HH:MM).
 */
export function formatLocalTimeHHMM(isoString) {
  if (typeof isoString !== 'string' || !isoString.trim()) {
    return '';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function formatBucketPart(label, prevBucket, currBucket) {
  const delta = computeBucketDelta(prevBucket, currBucket);
  if (delta.kind === 'missing') {
    return `${label} k. A.`;
  }

  const remainingText = formatPercentDe(currBucket.remainingFraction * 100);
  if (delta.kind === 'delta') {
    return `${label} -${formatPercentDe(delta.usedPercent)} (Rest: ${remainingText})`;
  }
  if (delta.kind === 'reset') {
    return `${label} Reset (Rest: ${remainingText})`;
  }
  return `${label} Rest: ${remainingText}`;
}

/**
 * Erzeugt die einzeilige deutsche Markdown-Anzeige für den Chat.
 */
export function formatQuotaMarkdown(currSnapshot, prevSnapshot) {
  const isGemini = /gemini/i.test(currSnapshot?.groupName ?? '');
  const prefix = isGemini ? 'Quota' : `Quota (${currSnapshot.groupName})`;

  const fiveHourPart = formatBucketPart(
    '5h',
    prevSnapshot?.fiveHour ?? null,
    currSnapshot?.fiveHour ?? null,
  );
  const weeklyPart = formatBucketPart(
    'Woche',
    prevSnapshot?.weekly ?? null,
    currSnapshot?.weekly ?? null,
  );

  const prevTime = formatLocalTimeHHMM(prevSnapshot?.measuredAt ?? '');
  const suffix = prevTime ? ` [seit ${prevTime}]` : ' (Startmessung)';

  return `${prefix}: ${fiveHourPart} | ${weeklyPart}${suffix}`;
}
