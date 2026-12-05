import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendQuotaLogRow,
  fetchConversationName,
  isWeeklyQuotaReset,
  resolveActiveLogPath,
} from './quota-log.mjs';
import { loadQuotaState, resolveStateDir, saveQuotaState } from './state.mjs';
import {
  detectOrchestratorUsed,
  detectSwarmUsed,
  findLatestPlannerStep,
  isSkippedModel,
  isStartOfUserTurn,
  isWaitingForUserInput,
  readTranscriptSteps,
  resolveActiveModel,
} from './transcript.mjs';
import {
  computeBucketDelta,
  extractGroupSnapshot,
  formatQuotaMarkdown,
  parseUsageJson,
  selectQuotaGroup,
} from './usage-format.mjs';

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = path.resolve(path.dirname(__filename), '..');

function logHookError(stateDir, error) {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    mkdirSync(stateDir, { recursive: true });
    appendFileSync(path.join(stateDir, 'last-error.log'), line, 'utf8');
  } catch {
    // Ignore secondary logging failures
  }
  process.stderr.write(`antigravity-quota-hook: ${message}\n`);
}

function writeEmptyAndReturn() {
  process.stdout.write('{}');
}

function computeElapsedMin(prevIso, currIso) {
  if (!prevIso || !currIso) {
    return null;
  }
  const diffMs = new Date(currIso).getTime() - new Date(prevIso).getTime();
  return Number.isFinite(diffMs) && diffMs >= 0 ? diffMs / 60_000 : null;
}

async function main() {
  let hookInput = {};
  try {
    const rawStdin = readFileSync(0, 'utf8').trim();
    if (rawStdin) {
      hookInput = JSON.parse(rawStdin);
    }
  } catch {
    writeEmptyAndReturn();
    return;
  }

  const isPreInvocation = hookInput?.hookEventName === 'PreInvocation';
  const steps = readTranscriptSteps(hookInput?.transcriptPath);
  const shouldRun = isPreInvocation
    ? isStartOfUserTurn(steps, hookInput)
    : isWaitingForUserInput(steps);
  if (!shouldRun) {
    writeEmptyAndReturn();
    return;
  }

  const latest = isPreInvocation ? { plannerStep: null } : findLatestPlannerStep(steps);
  const modelName = resolveActiveModel(hookInput, latest.plannerStep);
  if (isSkippedModel(modelName)) {
    writeEmptyAndReturn();
    return;
  }

  const stateDir = resolveStateDir(PLUGIN_ROOT, process.env);

  try {
    const rawUsage = execFileSync('agy', ['usage', '--json'], {
      encoding: 'utf8',
      timeout: 12000,
      windowsHide: true,
    });

    const groups = parseUsageJson(rawUsage);
    const group = selectQuotaGroup(groups, modelName);
    if (!group) {
      writeEmptyAndReturn();
      return;
    }

    const currSnapshot = extractGroupSnapshot(group, new Date().toISOString());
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
    const conversationName = await fetchConversationName(conversationId, process.env);

    appendQuotaLogRow(logFilePath, {
      timestamp: currSnapshot.measuredAt,
      event: isPreInvocation ? 'turn_start' : 'turn_end',
      conversationName,
      conversationId,
      groupName: currSnapshot.groupName,
      model: modelName,
      orchestrator: detectOrchestratorUsed(steps, modelName),
      swarm: detectSwarmUsed(steps),
      weeklyRemainingPct:
        typeof currSnapshot.weekly?.remainingFraction === 'number'
          ? currSnapshot.weekly.remainingFraction * 100
          : null,
      deltaPp: delta.kind === 'delta' ? delta.deltaPp : null,
      elapsedMin: computeElapsedMin(
        prevSnapshot?.measuredAt ?? '',
        currSnapshot.measuredAt,
      ),
      resetTime: currSnapshot.weekly?.resetTime ?? '',
    });

    const markdown = isPreInvocation
      ? ''
      : formatQuotaMarkdown(currSnapshot, prevSnapshot);
    state.groups[currSnapshot.groupName] = currSnapshot;
    state.logFiles[currSnapshot.groupName] = logFilePath;
    saveQuotaState(stateFilePath, state);

    if (isPreInvocation) {
      writeEmptyAndReturn();
      return;
    }

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            errorMessage: {
              userMessage: markdown,
            },
          },
        ],
      }),
    );
  } catch (err) {
    logHookError(stateDir, err);
    writeEmptyAndReturn();
  }
}

await main();
