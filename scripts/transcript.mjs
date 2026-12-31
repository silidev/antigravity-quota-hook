import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatShortModelName } from './usage-format.mjs';

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'config.json',
);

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
 * Extracts total prompt context tokens (`input_tokens + cache_read_tokens`)
 * from a PLANNER_RESPONSE step, or null when unavailable.
 */
export function extractContextTokens(plannerStep) {
  if (!plannerStep || typeof plannerStep !== 'object') {
    return null;
  }
  const hasInput =
    typeof plannerStep.input_tokens === 'number' &&
    Number.isFinite(plannerStep.input_tokens);
  const hasCache =
    typeof plannerStep.cache_read_tokens === 'number' &&
    Number.isFinite(plannerStep.cache_read_tokens);
  if (!hasInput && !hasCache) {
    return null;
  }
  const total =
    (hasInput ? plannerStep.input_tokens : 0) +
    (hasCache ? plannerStep.cache_read_tokens : 0);
  return total > 0 ? total : null;
}

/**
 * Extracts context size, growth since the previous turn, and first-step cache-hit
 * status for the current user turn.
 */
export function extractTurnContextInfo(steps, latestPlannerStep) {
  const contextTokens = extractContextTokens(latestPlannerStep);
  if (!Array.isArray(steps) || steps.length === 0) {
    return {
      contextTokens,
      contextDeltaTokens: null,
      cacheHit: null,
      cacheHitPct: null,
    };
  }

  let turnStartIndex = 0;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (isTurnBoundaryStep(steps, i)) {
      turnStartIndex = i + 1;
      break;
    }
  }

  let prevTurnTokens = null;
  for (let i = turnStartIndex - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.type === 'PLANNER_RESPONSE') {
      const tokens = extractContextTokens(step);
      if (tokens !== null) {
        prevTurnTokens = tokens;
        break;
      }
    }
  }

  let firstTurnPlanner = null;
  for (let i = turnStartIndex; i < steps.length; i += 1) {
    if (steps[i]?.type === 'PLANNER_RESPONSE') {
      firstTurnPlanner = steps[i];
      break;
    }
  }

  const contextDeltaTokens =
    contextTokens !== null && prevTurnTokens !== null
      ? contextTokens - prevTurnTokens
      : null;

  let cacheHit = null;
  let cacheHitPct = null;
  if (prevTurnTokens !== null && firstTurnPlanner) {
    const firstTotal = extractContextTokens(firstTurnPlanner);
    if (firstTotal !== null) {
      const firstCache =
        typeof firstTurnPlanner.cache_read_tokens === 'number' &&
        Number.isFinite(firstTurnPlanner.cache_read_tokens)
          ? firstTurnPlanner.cache_read_tokens
          : 0;
      cacheHit = firstCache > 0;
      cacheHitPct = Math.round((firstCache / firstTotal) * 100);
    }
  }

  return {
    contextTokens,
    contextDeltaTokens,
    cacheHit,
    cacheHitPct,
  };
}

/**
 * Loads the configured list of skipped model IDs/names from config.json.
 */
export function loadSkippedModels(configPath = DEFAULT_CONFIG_PATH) {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!Array.isArray(parsed?.skippedModels)) {
      return [];
    }
    return parsed.skippedModels
      .filter((entry) => typeof entry === 'string' && entry.trim())
      .map((entry) => entry.trim());
  } catch {
    return [];
  }
}

function normalizeModelKey(modelName) {
  return modelName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Returns true if the active model matches an entry in `skippedModels`.
 */
export function isSkippedModel(modelName, skippedModels = loadSkippedModels()) {
  if (typeof modelName !== 'string' || !modelName.trim() || !Array.isArray(skippedModels)) {
    return false;
  }
  const normalizedModel = normalizeModelKey(modelName);
  const shortModel = formatShortModelName(modelName).toLowerCase();
  return skippedModels.some((entry) => {
    if (typeof entry !== 'string' || !entry.trim()) {
      return false;
    }
    return (
      normalizedModel === normalizeModelKey(entry) ||
      (shortModel && shortModel === entry.trim().toLowerCase())
    );
  });
}

/**
 * Returns only the transcript steps belonging to the current user turn.
 */
export function getCurrentTurnSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return [];
  }
  let startIndex = 0;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (isTurnBoundaryStep(steps, i)) {
      startIndex = i + 1;
      break;
    }
  }
  return steps.slice(startIndex);
}

/**
 * Extracts unique model IDs from PLANNER_RESPONSE steps in the current user turn,
 * preserving order of first appearance.
 */
export function extractTurnModels(steps, fallbackModel = '') {
  const models = [];
  const seen = new Set();

  for (const step of getCurrentTurnSteps(steps)) {
    if (step?.type !== 'PLANNER_RESPONSE') {
      continue;
    }
    const model = typeof step.model === 'string' ? step.model.trim() : '';
    if (model && !seen.has(model)) {
      seen.add(model);
      models.push(model);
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
export function shouldSkipTurnModels(turnModels, skippedModels = loadSkippedModels()) {
  return (
    Array.isArray(turnModels) &&
    turnModels.length > 0 &&
    turnModels.every((model) => isSkippedModel(model, skippedModels))
  );
}

/**
 * Selects the primary model for quota-group lookup (preferring non-skipped models).
 */
export function selectPrimaryTurnModel(
  turnModels,
  fallbackModel = '',
  skippedModels = loadSkippedModels(),
) {
  if (Array.isArray(turnModels) && turnModels.length > 0) {
    const nonSkipped = turnModels.find((model) => !isSkippedModel(model, skippedModels));
    return nonSkipped ?? turnModels[0];
  }
  return typeof fallbackModel === 'string' ? fallbackModel.trim() : '';
}

/**
 * Returns true if the Orchestrator (or plan/execute mode) was used in the current turn.
 */
export function detectTurnOrchestratorUsed(steps, modelName = '') {
  return detectOrchestratorUsed(getCurrentTurnSteps(steps), modelName);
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
