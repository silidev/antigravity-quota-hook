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
 * Returns true when the step at `index` is a post-turn wakeup SYSTEM_MESSAGE
 * (preceded by a completed PLANNER_RESPONSE without tool_calls or trailing GENERIC).
 */
export function isWakeupSystemMessage(steps, index) {
  if (!Array.isArray(steps) || steps[index]?.type !== 'SYSTEM_MESSAGE') {
    return false;
  }

  for (let j = index - 1; j >= 0; j -= 1) {
    const prev = steps[j];
    if (!prev || typeof prev !== 'object') {
      continue;
    }
    if (prev.type === 'USER_INPUT' || prev.type === 'GENERIC') {
      return false;
    }
    if (prev.type === 'PLANNER_RESPONSE') {
      return !(Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0);
    }
  }

  return false;
}

/**
 * Returns true when the step at `index` starts a new turn (USER_INPUT or wakeup SYSTEM_MESSAGE).
 */
export function isTurnBoundaryStep(steps, index) {
  return steps[index]?.type === 'USER_INPUT' || isWakeupSystemMessage(steps, index);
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

    if (isTurnBoundaryStep(steps, i)) {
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
 * Returns true when the current PreInvocation is the start of a new user turn
 * (either an empty transcript at invocation 0 or a new USER_INPUT with no PLANNER_RESPONSE yet).
 */
export function isStartOfUserTurn(steps, hookInput = {}) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return hookInput?.invocationNum === 0 || hookInput?.invocationNum === undefined;
  }
  const { plannerStep } = findLatestPlannerStep(steps);
  return plannerStep === null;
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
 * Returns true if the active model should be skipped (only Gemini 4 Hydrogen Low and Medium).
 */
export function isSkippedModel(modelName) {
  return (
    typeof modelName === 'string' &&
    /hydrogen/i.test(modelName) &&
    /\b(low|medium)\b/i.test(modelName)
  );
}

/**
 * Extracts unique model IDs from PLANNER_RESPONSE steps in the current user turn,
 * preserving order of first appearance.
 */
export function extractTurnModels(steps, fallbackModel = '') {
  const models = [];
  const seen = new Set();

  if (Array.isArray(steps) && steps.length > 0) {
    let startIndex = 0;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (isTurnBoundaryStep(steps, i)) {
        startIndex = i + 1;
        break;
      }
    }

    for (let i = startIndex; i < steps.length; i += 1) {
      const step = steps[i];
      if (step?.type !== 'PLANNER_RESPONSE') {
        continue;
      }
      const model = typeof step.model === 'string' ? step.model.trim() : '';
      if (model && !seen.has(model)) {
        seen.add(model);
        models.push(model);
      }
    }
  }

  if (models.length === 0 && typeof fallbackModel === 'string' && fallbackModel.trim()) {
    models.push(fallbackModel.trim());
  }

  return models;
}

/**
 * Returns true when every model that ran in the turn is a skipped model.
 */
export function shouldSkipTurnModels(turnModels) {
  return (
    Array.isArray(turnModels) &&
    turnModels.length > 0 &&
    turnModels.every((model) => isSkippedModel(model))
  );
}

/**
 * Selects the primary model for quota-group lookup (preferring non-skipped models).
 */
export function selectPrimaryTurnModel(turnModels, fallbackModel = '') {
  if (Array.isArray(turnModels) && turnModels.length > 0) {
    const nonSkipped = turnModels.find((model) => !isSkippedModel(model));
    return nonSkipped ?? turnModels[0];
  }
  return typeof fallbackModel === 'string' ? fallbackModel.trim() : '';
}

/**
 * Returns true if the Orchestrator (or plan/execute mode) was used in this conversation.
 */
export function detectOrchestratorUsed(steps, modelName = '') {
  if (typeof modelName === 'string' && /orchestrator/i.test(modelName)) {
    return true;
  }
  if (!Array.isArray(steps)) {
    return false;
  }
  for (const step of steps) {
    if (!step || typeof step !== 'object') {
      continue;
    }
    if (typeof step.model === 'string' && /orchestrator/i.test(step.model)) {
      return true;
    }
    if (Array.isArray(step.tool_calls)) {
      for (const call of step.tool_calls) {
        if (call?.name === 'exit_plan_mode' || call?.name === 'enter_plan_mode') {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Returns true if Swarm was used in this conversation.
 */
export function detectSwarmUsed(steps) {
  if (!Array.isArray(steps)) {
    return false;
  }
  for (const step of steps) {
    if (!step || typeof step !== 'object') {
      continue;
    }
    if (
      step.type === 'USER_INPUT' &&
      typeof step.content === 'string' &&
      /(^|\s)\/swarm\b/i.test(step.content)
    ) {
      return true;
    }
    if (Array.isArray(step.tool_calls)) {
      for (const call of step.tool_calls) {
        if (call?.name === 'swarm') {
          return true;
        }
      }
    }
  }
  return false;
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
