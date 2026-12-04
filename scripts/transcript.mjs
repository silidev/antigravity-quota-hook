import { readFileSync } from 'node:fs';

/**
 * Parst den Inhalt einer JSONL-Transkriptdatei in einzelne Step-Objekte.
 * Leere oder fehlerhafte Zeilen werden sicher übersprungen.
 */
export function parseTranscriptLines(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return [];
  }

  const steps = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        steps.push(parsed);
      }
    } catch {
      // Unvollständige oder fehlerhafte Zeilen ignorieren
    }
  }
  return steps;
}

/**
 * Sucht rückwärts ab dem Transkript-Ende nach dem letzten PLANNER_RESPONSE-Step
 * im aktuellen Nutzer-Turn und prüft, ob danach noch GENERIC-Toolergebnisse folgen.
 */
export function findLatestPlannerStep(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { plannerStep: null, hasTrailingToolResults: false };
  }

  let hasTrailingToolResults = false;

  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!step || typeof step !== 'object') {
      continue;
    }

    if (step.type === 'USER_INPUT') {
      return { plannerStep: null, hasTrailingToolResults: false };
    }

    if (step.type === 'GENERIC') {
      hasTrailingToolResults = true;
      continue;
    }

    if (step.type === 'PLANNER_RESPONSE') {
      return { plannerStep: step, hasTrailingToolResults };
    }
  }

  return { plannerStep: null, hasTrailingToolResults: false };
}

/**
 * Gibt true zurück, wenn der Agent aktuell fertig ist und wieder auf eine
 * Nutzereingabe wartet (letzter PLANNER_RESPONSE ohne tool_calls und ohne nachfolgende Tool-Ergebnisse).
 */
export function isWaitingForUserInput(steps) {
  const { plannerStep, hasTrailingToolResults } = findLatestPlannerStep(steps);
  if (!plannerStep || hasTrailingToolResults) {
    return false;
  }
  const hasToolCalls =
    Array.isArray(plannerStep.tool_calls) && plannerStep.tool_calls.length > 0;
  return !hasToolCalls;
}

/**
 * Ermittelt das aktive Modell aus dem letzten PLANNER_RESPONSE-Step oder
 * alternativ aus dem Hook-Eingabeobjekt.
 */
export function resolveActiveModel(hookInput, plannerStep) {
  if (typeof plannerStep?.model === 'string' && plannerStep.model.trim()) {
    return plannerStep.model.trim();
  }
  if (typeof hookInput?.modelName === 'string' && hookInput.modelName.trim()) {
    return hookInput.modelName.trim();
  }
  return '';
}

/**
 * Prüft, ob das aktive Modell übersprungen werden soll (alle Gemini-4-Hydrogen-Stufen).
 */
export function isSkippedModel(modelName) {
  return typeof modelName === 'string' && /hydrogen/i.test(modelName);
}

/**
 * Liest eine Transkriptdatei sicher ein und liefert die geparsten Steps.
 */
export function readTranscriptSteps(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) {
    return [];
  }
  try {
    const raw = readFileSync(transcriptPath, 'utf8');
    return parseTranscriptLines(raw);
  } catch {
    return [];
  }
}
