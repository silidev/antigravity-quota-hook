import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TIMEOUT_USER_MESSAGE,
  USAGE_TIMEOUT_MS,
  buildInjectUserMessage,
  executeQuotaHook,
  isTimeoutError,
} from '../scripts/quota-hook.mjs';
import { assertEquals, runAsyncTests } from './test-helpers.mjs';

function createTimeoutError() {
  const err = new Error('spawnSync agy ETIMEDOUT');
  err.code = 'ETIMEDOUT';
  err.errno = -4039;
  err.signal = 'SIGTERM';
  return err;
}

function createTurnEndTranscript(tmpDir, model = 'gemini-4-neon-high') {
  const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
  const lines = [
    JSON.stringify({ type: 'USER_INPUT', content: 'Check status' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', model, tool_calls: [] }),
  ];
  writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');
  return transcriptPath;
}

function createTurnStartTranscript(tmpDir) {
  const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
  const lines = [
    JSON.stringify({ type: 'USER_INPUT', content: 'Check status' }),
  ];
  writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');
  return transcriptPath;
}

function createMemoryStderr() {
  let text = '';
  return {
    stream: {
      write(chunk) {
        text += String(chunk);
      },
    },
    read() {
      return text;
    },
  };
}

function testTimeoutConfigAndIsTimeoutError() {
  assertEquals(USAGE_TIMEOUT_MS, 12000, 'Timeout stays at 12000ms');
  assertEquals(isTimeoutError(createTimeoutError()), true, 'Detects code ETIMEDOUT');
  assertEquals(
    isTimeoutError({ errno: 'ETIMEDOUT' }),
    true,
    'Detects errno ETIMEDOUT',
  );
  assertEquals(
    isTimeoutError(new Error('spawnSync agy ETIMEDOUT')),
    true,
    'Detects ETIMEDOUT in message',
  );
  assertEquals(
    isTimeoutError(Object.assign(new Error('spawnSync agy ENOENT'), { code: 'ENOENT' })),
    false,
    'Ignores non-timeout error ENOENT',
  );
  assertEquals(isTimeoutError(null), false, 'Ignores null');
}

async function testPostInvocationTimeoutShowsBannerAndLogsError() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-post-timeout-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = createTurnEndTranscript(tmpDir);
    const stderr = createMemoryStderr();

    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-timeout',
        modelName: 'gemini-4-neon-high',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          throw createTimeoutError();
        },
        stderr: stderr.stream,
      },
    );

    assertEquals(
      result,
      buildInjectUserMessage(
        `⚠️ Thinking: High (not Medium)\n${TIMEOUT_USER_MESSAGE} | Model: Neon High`,
      ),
      'PostInvocation timeout returns visible injectSteps banner with model',
    );

    const logPath = path.join(stateDir, 'last-error.log');
    assertEquals(existsSync(logPath), true, 'last-error.log is written');
    const logContent = readFileSync(logPath, 'utf8');
    assertEquals(
      logContent.includes('ETIMEDOUT'),
      true,
      'last-error.log records ETIMEDOUT',
    );
    assertEquals(
      stderr.read().includes('ETIMEDOUT'),
      true,
      'stderr records ETIMEDOUT',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPreInvocationTimeoutStaysSilentAndLogsError() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-pre-timeout-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = createTurnStartTranscript(tmpDir);
    const stderr = createMemoryStderr();

    const result = await executeQuotaHook(
      {
        hookEventName: 'PreInvocation',
        transcriptPath,
        conversationId: 'cid-pre-timeout',
        modelName: 'gemini-4-neon-high',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          throw createTimeoutError();
        },
        stderr: stderr.stream,
      },
    );

    assertEquals(result, {}, 'PreInvocation timeout stays silent');

    const logPath = path.join(stateDir, 'last-error.log');
    assertEquals(existsSync(logPath), true, 'last-error.log is written on PreInvocation timeout');
    assertEquals(
      readFileSync(logPath, 'utf8').includes('ETIMEDOUT'),
      true,
      'last-error.log records ETIMEDOUT on PreInvocation',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPostInvocationNonTimeoutErrorStaysSilentAndLogsError() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-non-timeout-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = createTurnEndTranscript(tmpDir);
    const stderr = createMemoryStderr();

    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-enoent',
        modelName: 'gemini-4-neon-high',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          const err = new Error('spawnSync agy ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
        stderr: stderr.stream,
      },
    );

    assertEquals(result, {}, 'Non-timeout errors remain silent');

    const logPath = path.join(stateDir, 'last-error.log');
    assertEquals(existsSync(logPath), true, 'last-error.log is written on ENOENT');
    assertEquals(
      readFileSync(logPath, 'utf8').includes('ENOENT'),
      true,
      'last-error.log records ENOENT',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPostInvocationSuccessReturnsQuotaBanner() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-success-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = createTurnEndTranscript(tmpDir);
    const stderr = createMemoryStderr();
    const rawUsage = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.9,
                  reset_time: '2026-12-09T12:00:00Z',
                },
              ],
            },
          ],
        },
      },
    });

    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-ok',
        modelName: 'gemini-4-neon-high',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => rawUsage,
        fetchConversation: async () => 'Sample Chat',
        now: () => '2026-12-05T12:00:00Z',
        stderr: stderr.stream,
      },
    );

    assertEquals(
      result,
      buildInjectUserMessage('⚠️ Thinking: High (not Medium)\nQuota: 90.0%, 4 d left, Neon High'),
      'Successful PostInvocation outputs formatted quota banner with model',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPostInvocationMixedPlanExecuteTurnMeasuresAndListsAllModels() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-mixed-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', content: 'Plan and run' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-medium',
        tool_calls: [{ name: 'exit_plan_mode' }],
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-hydrogen-medium',
        tool_calls: [],
      }),
    ];
    writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

    const rawUsage = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.91,
                  reset_time: '2026-12-09T12:00:00Z',
                },
              ],
            },
          ],
        },
      },
    });

    let usageCalls = 0;
    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-mixed',
        modelName: 'gemini-4-hydrogen-medium',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          usageCalls += 1;
          return rawUsage;
        },
        fetchConversation: async () => 'Mixed Turn',
        now: () => '2026-12-05T12:00:00Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(usageCalls, 1, 'Mixed turn executes agy usage');
    assertEquals(
      result,
      buildInjectUserMessage('Quota: 91.0%, 4 d left, Neon Medium → Hydrogen Medium'),
      'Mixed turn lists all models in order',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPostInvocationPureSkipTurnShowsModelsWithoutCallingUsage() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-skip-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = createTurnEndTranscript(tmpDir, 'gemini-4-hydrogen-low');
    let usageCalls = 0;

    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-skip',
        modelName: 'gemini-4-hydrogen-low',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        skippedModels: ['gemini-4-hydrogen-low'],
        execUsage: () => {
          usageCalls += 1;
          return '';
        },
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(usageCalls, 0, 'Pure skip turn does not call agy usage');
    assertEquals(
      result,
      buildInjectUserMessage('⚠️ Thinking: Low (not Medium)\nQuota: skipped | Model: Hydrogen Low'),
      'Pure skip turn still displays skipped model',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testWakeupHydrogenTurnIsSkippedWithoutCallingUsage() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-wakeup-skip-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', content: 'Earlier request' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [] }),
      JSON.stringify({ type: 'ERROR_MESSAGE', error: 'Quota: 81.8%' }),
      JSON.stringify({ type: 'SYSTEM_MESSAGE', content: '[Notice] server restart' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-low', tool_calls: [] }),
    ];
    writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');
    let usageCalls = 0;

    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-wakeup-skip',
        modelName: 'gemini-4-hydrogen-low',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        skippedModels: ['gemini-4-hydrogen-low'],
        execUsage: () => {
          usageCalls += 1;
          return '';
        },
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(usageCalls, 0, 'Wakeup turn with only Hydrogen Low does not call agy usage');
    assertEquals(
      result,
      buildInjectUserMessage('⚠️ Thinking: Low (not Medium)\nQuota: skipped | Model: Hydrogen Low'),
      'Wakeup turn does not pull Neon Medium from prior turn',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testHydrogenMediumIsMeasuredOnPreAndPostInvocation() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-hydrogen-med-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({ type: 'USER_INPUT', content: 'Run on Hydrogen Medium' })}\n`,
      'utf8',
    );

    const makeUsageJson = (fraction) =>
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    window: 'weekly',
                    remaining_fraction: fraction,
                    reset_time: '2026-12-09T12:00:00Z',
                  },
                ],
              },
            ],
          },
        },
      });

    let usageCalls = 0;
    const preResult = await executeQuotaHook(
      {
        hookEventName: 'PreInvocation',
        transcriptPath,
        conversationId: 'cid-hydrogen-med',
        modelName: 'gemini-4-hydrogen-medium',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        skippedModels: ['gemini-4-hydrogen-low'],
        execUsage: () => {
          usageCalls += 1;
          return makeUsageJson(0.9);
        },
        fetchConversation: async () => 'Hydrogen Medium Turn',
        now: () => '2026-12-05T12:00:00Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(usageCalls, 1, 'PreInvocation measures Hydrogen Medium');
    assertEquals(preResult, {}, 'PreInvocation remains silent');

    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ type: 'USER_INPUT', content: 'Run on Hydrogen Medium' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-medium', tool_calls: [] }),
      ].join('\n') + '\n',
      'utf8',
    );

    const postResult = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-hydrogen-med',
        modelName: 'gemini-4-hydrogen-medium',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        skippedModels: ['gemini-4-hydrogen-low'],
        execUsage: () => {
          usageCalls += 1;
          return makeUsageJson(0.895);
        },
        fetchConversation: async () => 'Hydrogen Medium Turn',
        now: () => '2026-12-05T12:01:00Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(usageCalls, 2, 'PostInvocation measures Hydrogen Medium');
    assertEquals(
      postResult,
      buildInjectUserMessage('Quota: 89.5%, -0.5pp, 4 d left, Hydrogen Medium, 1.0m'),
      'PostInvocation displays quota banner for Hydrogen Medium',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testWakeupNeonTurnMeasuresFromWakeupTurnStart() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-wakeup-neon-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const startLines = [
      JSON.stringify({ type: 'USER_INPUT', content: 'Earlier request' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [] }),
      JSON.stringify({ type: 'ERROR_MESSAGE', error: 'Quota: 81.8%' }),
      JSON.stringify({ type: 'SYSTEM_MESSAGE', content: '[Notice] server restart' }),
    ];
    writeFileSync(transcriptPath, `${startLines.join('\n')}\n`, 'utf8');

    const makeUsage = (fraction) =>
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    window: 'weekly',
                    remaining_fraction: fraction,
                    reset_time: '2026-12-13T10:36:51Z',
                  },
                ],
              },
            ],
          },
        },
      });

    let callIndex = 0;
    const preResult = await executeQuotaHook(
      {
        hookEventName: 'PreInvocation',
        transcriptPath,
        conversationId: 'cid-wakeup-neon',
        modelName: 'gemini-4-neon-medium',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          callIndex += 1;
          return makeUsage(0.8);
        },
        fetchConversation: async () => 'Wakeup Neon',
        now: () => '2026-12-07T21:39:09Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(preResult, {}, 'PreInvocation on wakeup stays silent');
    assertEquals(callIndex, 1, 'PreInvocation on wakeup measures initial snapshot');

    const endLines = [
      ...startLines,
      JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [] }),
    ];
    writeFileSync(transcriptPath, `${endLines.join('\n')}\n`, 'utf8');

    const postResult = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-wakeup-neon',
        modelName: 'gemini-4-neon-medium',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          callIndex += 1;
          return makeUsage(0.795);
        },
        fetchConversation: async () => 'Wakeup Neon',
        now: () => '2026-12-07T21:39:39Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(callIndex, 2, 'PostInvocation measures wakeup end snapshot');
    assertEquals(
      postResult,
      buildInjectUserMessage('Quota: 79.5%, -0.5pp, 6 d left, Neon Medium, 0.5m'),
      'PostInvocation computes elapsed and delta against wakeup PreInvocation snapshot',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMixedPlanExecuteWithSystemMessagePreservesAllModels() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-mixed-sys-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', content: 'Plan and run' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-medium',
        tool_calls: [{ name: 'exit_plan_mode' }],
      }),
      JSON.stringify({ type: 'GENERIC', content: 'Plan mode is off.' }),
      JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'Plan mode is off: this turn runs on the execution model.' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-hydrogen-medium',
        tool_calls: [],
      }),
    ];
    writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

    const rawUsage = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.91,
                  reset_time: '2026-12-09T12:00:00Z',
                },
              ],
            },
          ],
        },
      },
    });

    let usageCalls = 0;
    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-mixed-sys',
        modelName: 'gemini-4-hydrogen-medium',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => {
          usageCalls += 1;
          return rawUsage;
        },
        fetchConversation: async () => 'Mixed System Turn',
        now: () => '2026-12-05T12:00:00Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(usageCalls, 1, 'Mixed turn with mid-turn SYSTEM_MESSAGE executes agy usage');
    assertEquals(
      result,
      buildInjectUserMessage('Quota: 91.0%, 4 d left, Neon Medium → Hydrogen Medium'),
      'Mixed turn with mid-turn SYSTEM_MESSAGE preserves Neon Medium → Hydrogen Medium',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPostInvocationPrependsContextTokensK() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-context-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', content: 'Check context' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 12400,
        cache_read_tokens: 87600,
        tool_calls: [],
      }),
    ];
    writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

    const rawUsage = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.9,
                  reset_time: '2026-12-09T12:00:00Z',
                },
              ],
            },
          ],
        },
      },
    });

    const result = await executeQuotaHook(
      {
        hookEventName: 'PostInvocation',
        transcriptPath,
        conversationId: 'cid-context',
        modelName: 'gemini-4-neon-high',
      },
      {
        env: { PLUGIN_DATA: stateDir },
        execUsage: () => rawUsage,
        fetchConversation: async () => 'Context Chat',
        now: () => '2026-12-05T12:00:00Z',
        stderr: createMemoryStderr().stream,
      },
    );

    assertEquals(
      result,
      buildInjectUserMessage('⚠️ Thinking: High (not Medium)\n100k!, Quota: 90.0%, 4 d left, Neon High'),
      'Prepends rounded context tokens with warn marker, comma, and no label',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runQuotaHookTests() {
  return runAsyncTests(import.meta.url, [
    testTimeoutConfigAndIsTimeoutError,
    testPostInvocationTimeoutShowsBannerAndLogsError,
    testPreInvocationTimeoutStaysSilentAndLogsError,
    testPostInvocationNonTimeoutErrorStaysSilentAndLogsError,
    testPostInvocationSuccessReturnsQuotaBanner,
    testPostInvocationMixedPlanExecuteTurnMeasuresAndListsAllModels,
    testPostInvocationPureSkipTurnShowsModelsWithoutCallingUsage,
    testWakeupHydrogenTurnIsSkippedWithoutCallingUsage,
    testHydrogenMediumIsMeasuredOnPreAndPostInvocation,
    testWakeupNeonTurnMeasuresFromWakeupTurnStart,
    testMixedPlanExecuteWithSystemMessagePreservesAllModels,
    testPostInvocationPrependsContextTokensK,
  ]);
}
