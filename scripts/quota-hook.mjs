import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadAutoResetConfig,
  shouldAutoResetModel,
  triggerAutoResetModel,
} from './auto-reset-model.mjs';
import {
  appendCacheLogRow,
  extractTranscriptMetrics,
  recordCacheTurnEnd,
  recordCacheTurnStart,
} from './cache-log.mjs';
import {
  appendQuotaLogRow,
  fetchConversationName,
  isWeeklyQuotaReset,
  resolveActiveLogPath,
} from './quota-log.mjs';
import { recordRecentSample } from './quota-pace.mjs';
import { loadQuotaState, resolveStateDir, saveQuotaState } from './state.mjs';
import {
  detectOrchestratorUsed,
  detectSwarmUsed,
  detectTurnOrchestratorUsed,
  extractTurnContextInfo,
  extractTurnModels,
  findLatestPlannerStep,
  isSkippedModel,
  isStartOfUserTurn,
  isWaitingForUserInput,
  loadSkippedModels,
  readTranscriptSteps,
  resolveActiveModel,
  selectPrimaryTurnModel,
  shouldSkipTurnModels,
} from './transcript.mjs';
import {
  computeBucketDelta,
  extractGroupSnapshot,
  formatEffortWarning,
  formatModelsTag,
  formatQuotaMarkdown,
  formatSkippedQuotaMarkdown,
  parseUsageJson,
  selectQuotaGroup,
} from './usage-format.mjs';

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = path.resolve(path.dirname(__filename), '..');

export const USAGE_TIMEOUT_MS = 12000;
export const TIMEOUT_USER_MESSAGE = 'Quota: timed out after 12s (agy usage).';

export function isTimeoutError(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }
  if (error.code === 'ETIMEDOUT' || error.errno === 'ETIMEDOUT') {
    return true;
  }
  return typeof error.message === 'string' && /\bETIMEDOUT\b/.test(error.message);
}

export function buildInjectUserMessage(userMessage) {
  return {
    injectSteps: [
      {
        errorMessage: {
          userMessage,
        },
      },
    ],
  };
}

function logHookError(stateDir, error, stderr = process.stderr) {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(path.join(stateDir, 'last-error.log'), line, 'utf8');
  } catch {
    // Ignore secondary logging failures
  }
  stderr.write(`antigravity-quota-hook: ${message}\n`);
}

function defaultExecUsage() {
  return execFileSync('agy', ['usage', '--json'], {
    encoding: 'utf8',
    timeout: USAGE_TIMEOUT_MS,
    windowsHide: true,
  });
}

function computeElapsedMin(prevIso, currIso) {
  if (!prevIso || !currIso) {
    return null;
  }
  const diffMs = new Date(currIso).getTime() - new Date(prevIso).getTime();
  return Number.isFinite(diffMs) && diffMs >= 0 ? diffMs / 60_000 : null;
}

/**
 * Executes the quota hook for a parsed stdin payload and returns the JSON response object.
 */
export async function executeQuotaHook(hookInput, options = {}) {
  const env = options.env ?? process.env;
  const execUsage = options.execUsage ?? defaultExecUsage;
  const fetchConversation = options.fetchConversation ?? fetchConversationName;
  const now = options.now ?? (() => new Date().toISOString());
  const stderr = options.stderr ?? process.stderr;
  const skippedModels = options.skippedModels ?? loadSkippedModels(options.configPath);
  const autoResetConfig =
    options.autoResetConfig ?? loadAutoResetConfig(options.configPath);
  const spawnSwitch = options.spawnSwitch;

  const isPreInvocation = hookInput?.hookEventName === 'PreInvocation';
  const steps = readTranscriptSteps(hookInput?.transcriptPath);
  const shouldRun = isPreInvocation
    ? isStartOfUserTurn(steps, hookInput)
    : isWaitingForUserInput(steps);
  if (!shouldRun) {
    return {};
  }

  const latest = isPreInvocation ? { plannerStep: null } : findLatestPlannerStep(steps);
  const contextInfo = isPreInvocation ? null : extractTurnContextInfo(steps, latest.plannerStep);
  const fallbackModel = resolveActiveModel(hookInput, latest.plannerStep);
  const turnModels = isPreInvocation ? [] : extractTurnModels(steps, fallbackModel);

  if (isPreInvocation) {
    if (isSkippedModel(fallbackModel, skippedModels)) {
      return {};
    }
  } else if (shouldSkipTurnModels(turnModels, skippedModels)) {
    return buildInjectUserMessage(formatSkippedQuotaMarkdown(turnModels, contextInfo));
  }

  const modelName = isPreInvocation
    ? fallbackModel
    : selectPrimaryTurnModel(turnModels, fallbackModel, skippedModels);
  const loggedModel = isPreInvocation
    ? modelName
    : turnModels.length > 0
      ? turnModels.join(' -> ')
      : modelName;

  const stateDir = resolveStateDir(PLUGIN_ROOT, env);

  try {
    const rawUsage = execUsage();

    const groups = parseUsageJson(rawUsage);
    const group = selectQuotaGroup(groups, modelName);
    if (!group) {
      return {};
    }

    const currSnapshot = extractGroupSnapshot(group, now());
    const stateFilePath = path.join(stateDir, 'quota-state.json');
    const state = loadQuotaState(stateFilePath);
    const prevSnapshot = state.groups[currSnapshot.groupName] ?? null;

    const didReset = isWeeklyQuotaReset(
      prevSnapshot?.weekly ?? null,
      currSnapshot.weekly,
    );
    const logsDir = path.join(stateDir, 'logs');
    const logFilePath = resolveActiveLogPath(
      logsDir,
      state.logFiles[currSnapshot.groupName] ?? '',
      didReset,
      currSnapshot.measuredAt,
    );

    const delta = computeBucketDelta(
      prevSnapshot?.weekly ?? null,
      currSnapshot.weekly,
    );
    const conversationId =
      typeof hookInput?.conversationId === 'string' ? hookInput.conversationId : '';
    const conversationName = await fetchConversation(conversationId, env);
    const orchestrator = detectOrchestratorUsed(steps, modelName);
    const swarm = detectSwarmUsed(steps);
    const remainingFraction =
      typeof currSnapshot.weekly?.remainingFraction === 'number'
        ? currSnapshot.weekly.remainingFraction
        : null;
    const resetTime = currSnapshot.weekly?.resetTime ?? '';

    appendQuotaLogRow(logFilePath, {
      timestamp: currSnapshot.measuredAt,
      event: isPreInvocation ? 'turn_start' : 'turn_end',
      conversationName,
      conversationId,
      groupName: currSnapshot.groupName,
      model: loggedModel,
      orchestrator,
      swarm,
      weeklyRemainingPct: remainingFraction !== null ? remainingFraction * 100 : null,
      deltaPp: delta.kind === 'delta' ? delta.deltaPp : null,
      elapsedMin: computeElapsedMin(
        prevSnapshot?.measuredAt ?? '',
        currSnapshot.measuredAt,
      ),
      resetTime,
    });

    let idleGapMin = null;
    if (isPreInvocation) {
      recordCacheTurnStart(state, {
        conversationId,
        groupName: currSnapshot.groupName,
        model: loggedModel,
        remainingFraction,
        resetTime,
        timestamp: currSnapshot.measuredAt,
      });
    } else {
      const cacheEntry = recordCacheTurnEnd(state, {
        conversationId,
        groupName: currSnapshot.groupName,
        model: loggedModel,
        remainingFraction,
        resetTime,
        timestamp: currSnapshot.measuredAt,
        orchestrator,
        swarm,
        transcriptMetrics: extractTranscriptMetrics(steps, hookInput?.transcriptPath),
      });
      if (cacheEntry) {
        idleGapMin = cacheEntry.idleGapMin;
        appendCacheLogRow(path.join(logsDir, 'cache-ttl-log.csv'), cacheEntry);
      }
    }

    const recentSamples = state.recentSamples?.[currSnapshot.groupName] ?? [];
    const markdown = isPreInvocation
      ? ''
      : formatQuotaMarkdown(
          currSnapshot,
          prevSnapshot,
          turnModels,
          idleGapMin,
          contextInfo,
          recentSamples,
        );
    recordRecentSample(state, currSnapshot);
    state.groups[currSnapshot.groupName] = currSnapshot;
    state.logFiles[currSnapshot.groupName] = logFilePath;
    saveQuotaState(stateFilePath, state);

    if (isPreInvocation) {
      return {};
    }

    if (
      shouldAutoResetModel({
        config: autoResetConfig,
        turnModels,
        isPreInvocation,
        turnOrchestratorUsed: detectTurnOrchestratorUsed(steps, modelName),
      })
    ) {
      triggerAutoResetModel(autoResetConfig, spawnSwitch);
    }

    return buildInjectUserMessage(markdown);
  } catch (err) {
    logHookError(stateDir, err, stderr);
    if (!isPreInvocation && isTimeoutError(err)) {
      const modelsTag = formatModelsTag(turnModels);
      const timeoutLine = modelsTag
        ? `${TIMEOUT_USER_MESSAGE} | ${modelsTag}`
        : TIMEOUT_USER_MESSAGE;
      const effortWarning = formatEffortWarning(turnModels);
      const timeoutMsg = effortWarning
        ? `${effortWarning}\n${timeoutLine}`
        : timeoutLine;
      return buildInjectUserMessage(timeoutMsg);
    }
    return {};
  }
}

async function main() {
  let hookInput = {};
  try {
    const rawStdin = readFileSync(0, 'utf8').trim();
    if (rawStdin) {
      hookInput = JSON.parse(rawStdin);
    }
  } catch {
    process.stdout.write('{}');
    return;
  }

  const output = await executeQuotaHook(hookInput);
  process.stdout.write(JSON.stringify(output));
}

function isExecutedDirectly() {
  if (!process.argv[1]) {
    return false;
  }
  const entryPath = path.resolve(process.argv[1]);
  const modulePath = path.resolve(__filename);
  return process.platform === 'win32'
    ? entryPath.toLowerCase() === modulePath.toLowerCase()
    : entryPath === modulePath;
}

if (isExecutedDirectly()) {
  await main();
}
