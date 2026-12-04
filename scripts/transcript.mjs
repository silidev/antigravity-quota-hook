import { readFileSync } from 'node:fs';

/**
 * Parses a JSONL transcript string into an array of step objects.
 * Blank or malformed lines are safely skipped.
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
      // Ignore incomplete or malformed lines
    }
  }
  return steps;
}

/**
 * Walks backwards from the end of the transcript to find the latest
 * PLANNER_RESPONSE in the current user turn and checks for trailing tool results.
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
 * Returns true when the agent has finished and is waiting for user input
 * (latest PLANNER_RESPONSE has no tool_calls and no trailing tool results).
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
 * Resolves the active model ID from the latest PLANNER_RESPONSE step,
 * falling back to the hook stdin payload.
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
 * Returns true if the active model should be skipped (all Gemini 4 Hydrogen tiers).
 */
export function isSkippedModel(modelName) {
  return typeof modelName === 'string' && /hydrogen/i.test(modelName);
}

/**
 * Safely reads a JSONL transcript file and returns parsed step objects.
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
