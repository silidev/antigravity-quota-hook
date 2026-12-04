import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQuotaState, resolveStateDir, saveQuotaState } from './state.mjs';
import {
  findLatestPlannerStep,
  isSkippedModel,
  isWaitingForUserInput,
  readTranscriptSteps,
  resolveActiveModel,
} from './transcript.mjs';
import {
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
    // Sekundären Schreibfehler ignorieren
  }
  process.stderr.write(`antigravity-quota-hook: ${message}\n`);
}

function writeEmptyAndReturn() {
  process.stdout.write('{}');
}

function main() {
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

  const steps = readTranscriptSteps(hookInput?.transcriptPath);
  if (!isWaitingForUserInput(steps)) {
    writeEmptyAndReturn();
    return;
  }

  const { plannerStep } = findLatestPlannerStep(steps);
  const modelName = resolveActiveModel(hookInput, plannerStep);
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

    const markdown = formatQuotaMarkdown(currSnapshot, prevSnapshot);
    state.groups[currSnapshot.groupName] = currSnapshot;
    saveQuotaState(stateFilePath, state);

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: markdown,
              },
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

main();
