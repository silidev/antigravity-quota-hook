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
 * Berechnet die vorzeichenbehaftete Veränderung (in Prozentpunkten)
 * zwischen vorherigem und aktuellem Quota-Bucket.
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
 * Formatiert eine Prozentzahl im deutschen Format mit einer Nachkommastelle (z. B. 88,9%).
 */
export function formatPercentDe(percentNumber) {
  return `${percentNumber.toFixed(1).replace('.', ',')}%`;
}

/**
 * Formatiert eine Prozentpunkt-Differenz mit einer Nachkommastelle (z. B. -1,1pp, +2,0pp, 0,0pp).
 */
export function formatDeltaPpDe(deltaPp) {
  const rounded = Math.round(deltaPp * 10) / 10;
  if (rounded === 0) {
    return '0,0pp';
  }
  const formatted = Math.abs(rounded).toFixed(1).replace('.', ',');
  return rounded > 0 ? `+${formatted}pp` : `-${formatted}pp`;
}

/**
 * Formatiert die Messdauer zwischen zwei ISO-Zeitstempeln in Minuten mit einer Nachkommastelle.
 */
export function formatElapsedMinutesDe(prevIso, currIso) {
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
  return `${minutes.toFixed(1).replace('.', ',')} min`;
}

function formatWeeklyPart(prevBucket, currBucket) {
  const delta = computeBucketDelta(prevBucket, currBucket);
  if (delta.kind === 'missing') {
    return 'k. A.';
  }

  const remainingText = formatPercentDe(currBucket.remainingFraction * 100);
  if (delta.kind === 'delta') {
    return `${remainingText}, ${formatDeltaPpDe(delta.deltaPp)}`;
  }
  return remainingText;
}

/**
 * Berechnet den Hinweis " Resets in X days." aus resetTime und measuredAt.
 * Gibt bei fehlendem, ungültigem oder bereits vergangenem resetTime "" zurück.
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

  const days = Math.round(diffMs / 86_400_000);
  if (days === 0) {
    return ' Resets in <1 day.';
  }
  if (days === 1) {
    return ' Resets in 1 day.';
  }
  return ` Resets in ${days} days.`;
}

/**
 * Erzeugt die einzeilige deutsche Anzeige für den Chat (nur Wochen-Quota).
 */
export function formatQuotaMarkdown(currSnapshot, prevSnapshot) {
  const isGemini = /gemini/i.test(currSnapshot?.groupName ?? '');
  const prefix = isGemini ? 'Quota' : `Quota (${currSnapshot.groupName})`;

  const weeklyPart = formatWeeklyPart(
    prevSnapshot?.weekly ?? null,
    currSnapshot?.weekly ?? null,
  );

  const elapsed = formatElapsedMinutesDe(
    prevSnapshot?.measuredAt ?? '',
    currSnapshot?.measuredAt ?? '',
  );
  const elapsedSuffix = elapsed ? ` [${elapsed}]` : '';
  const resetSuffix = formatResetInDays(
    currSnapshot?.weekly?.resetTime ?? '',
    currSnapshot?.measuredAt ?? '',
  );

  return `${prefix}: ${weeklyPart}${elapsedSuffix}${resetSuffix}`;
}
