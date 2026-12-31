import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectOrchestratorUsed,
  detectSwarmUsed,
  extractContextTokens,
  extractTurnContextInfo,
  extractTurnModels,
  isSkippedModel,
  isStartOfUserTurn,
  isWaitingForUserInput,
  loadSkippedModels,
  parseTranscriptLines,
  resolveActiveModel,
  selectPrimaryTurnModel,
  shouldSkipTurnModels,
} from '../scripts/transcript.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

function testParseTranscriptLinesSkipsMalformedAndEmptyLines() {
  const raw = [
    '',
    '{"type":"USER_INPUT","content":"hi"}',
    '{broken-json',
    '{"type":"PLANNER_RESPONSE","model":"gemini-4-neon-high"}',
    '   ',
  ].join('\n');

  const steps = parseTranscriptLines(raw);
  assertEquals(steps.length, 2, 'Only valid JSON lines should be parsed');
  assertEquals(steps[0].type, 'USER_INPUT');
  assertEquals(steps[1].model, 'gemini-4-neon-high');
}

function testIsWaitingForUserInputTrueOnFinalPlannerResponseWithoutToolCalls() {
  const steps = [
    { type: 'USER_INPUT' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', tool_calls: [{ name: 'run_command' }] },
    { type: 'GENERIC', content: 'ok' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', content: 'Done!' },
  ];
  assertEquals(isWaitingForUserInput(steps), true);
}

function testIsWaitingForUserInputFalseWhenPlannerHasToolCallsAndTrailingGeneric() {
  const steps = [
    { type: 'USER_INPUT' },
    { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file' }] },
    { type: 'GENERIC', content: 'file content' },
  ];
  assertEquals(isWaitingForUserInput(steps), false);
}

function testIsWaitingForUserInputFalseWhenPlannerHasToolCallsWithoutTrailingSteps() {
  const steps = [
    { type: 'USER_INPUT' },
    { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file' }] },
  ];
  assertEquals(isWaitingForUserInput(steps), false);
}

function testIsWaitingForUserInputFalseOnUserInputOnlyOrEmpty() {
  assertEquals(isWaitingForUserInput([]), false, 'Empty transcript');
  assertEquals(isWaitingForUserInput([{ type: 'USER_INPUT' }]), false, 'Only USER_INPUT');
}

function testIsStartOfUserTurn() {
  assertEquals(isStartOfUserTurn([], { invocationNum: 0 }), true, 'Empty transcript at invocation 0');
  assertEquals(isStartOfUserTurn([], { invocationNum: 2 }), false, 'Empty transcript at invocation 2');
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'PLANNER_RESPONSE', content: 'reply' },
      { type: 'USER_INPUT', content: 'second' },
    ]),
    true,
    'New USER_INPUT after prior PLANNER_RESPONSE',
  );
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file' }] },
      { type: 'GENERIC', content: 'data' },
    ]),
    false,
    'Mid-turn tool loop',
  );
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'PLANNER_RESPONSE', content: 'reply' },
    ]),
    false,
    'Already responded without new USER_INPUT',
  );
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'PLANNER_RESPONSE', content: 'reply', tool_calls: [] },
      { type: 'ERROR_MESSAGE', error: 'Quota: 80%' },
      { type: 'SYSTEM_MESSAGE', content: '[Notice] server restart wakeup' },
    ]),
    true,
    'Wakeup SYSTEM_MESSAGE after completed turn + ERROR_MESSAGE starts new turn',
  );
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'PLANNER_RESPONSE', content: 'reply' },
      { type: 'SYSTEM_MESSAGE', content: '[Notice] wakeup without error banner' },
    ]),
    true,
    'Wakeup SYSTEM_MESSAGE after completed turn without ERROR_MESSAGE starts new turn',
  );
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'exit_plan_mode' }] },
      { type: 'GENERIC', content: 'Plan mode is off.' },
      { type: 'SYSTEM_MESSAGE', content: 'Plan mode is off: execute plan' },
    ]),
    false,
    'Mid-turn Plan-mode SYSTEM_MESSAGE after GENERIC does not start a new turn',
  );
  assertEquals(
    isStartOfUserTurn([
      { type: 'USER_INPUT', content: 'first' },
      { type: 'SYSTEM_MESSAGE', content: '[plan review due]' },
    ]),
    true,
    'SYSTEM_MESSAGE right after USER_INPUT stays in new turn bounded by USER_INPUT',
  );
}

function testResolveActiveModelPrefersPlannerStepModel() {
  const model = resolveActiveModel(
    { modelName: 'auto' },
    { model: 'gemini-4-neon-high' },
  );
  assertEquals(model, 'gemini-4-neon-high');

  const fallback = resolveActiveModel({ modelName: 'gemini-4-hydrogen-low' }, {});
  assertEquals(fallback, 'gemini-4-hydrogen-low');
}

function testIsSkippedModelMatchesConfiguredModels() {
  const skipped = ['gemini-4-hydrogen-low'];
  assertEquals(isSkippedModel('gemini-4-hydrogen-low', skipped), true);
  assertEquals(isSkippedModel('Gemini 4 Hydrogen (Low)', skipped), true);
  assertEquals(isSkippedModel('Hydrogen Low', ['Hydrogen Low']), true);

  assertEquals(isSkippedModel('gemini-4-hydrogen-medium', skipped), false);
  assertEquals(isSkippedModel('Gemini 4 Hydrogen (Medium)', skipped), false);
  assertEquals(isSkippedModel('gemini-4-hydrogen-high', skipped), false);
  assertEquals(isSkippedModel('gemini-4-hydrogen-xhigh', skipped), false);
  assertEquals(isSkippedModel('Gemini 4 Hydrogen (High)', skipped), false);
  assertEquals(isSkippedModel('Gemini 4 Hydrogen (XHigh)', skipped), false);
  assertEquals(isSkippedModel('gemini-4-neon-low', skipped), false);
  assertEquals(isSkippedModel('gemini-4-neon-high', skipped), false);
  assertEquals(isSkippedModel('gemini-4-carbon-medium', skipped), false);
  assertEquals(isSkippedModel('claude-opus-5-5-high', skipped), false);
  assertEquals(isSkippedModel('', skipped), false);
  assertEquals(isSkippedModel('gemini-4-hydrogen-low', []), false);
}

function testLoadSkippedModelsReadsConfigSafely() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-cfg-'));
  try {
    const validPath = path.join(tmpDir, 'config.json');
    writeFileSync(
      validPath,
      JSON.stringify({ skippedModels: [' gemini-4-hydrogen-low ', '', 42, 'Hydrogen Medium'] }),
      'utf8',
    );
    assertEquals(
      loadSkippedModels(validPath),
      ['gemini-4-hydrogen-low', 'Hydrogen Medium'],
      'Loads and trims valid string entries',
    );

    const invalidPath = path.join(tmpDir, 'broken.json');
    writeFileSync(invalidPath, '{broken', 'utf8');
    assertEquals(loadSkippedModels(invalidPath), [], 'Malformed JSON falls back to empty array');

    assertEquals(
      loadSkippedModels(path.join(tmpDir, 'missing.json')),
      [],
      'Missing config falls back to empty array',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testDetectOrchestratorUsed() {
  assertEquals(
    detectOrchestratorUsed([], 'gemini-pro-orchestrator-neon'),
    true,
    'Orchestrator model name',
  );
  assertEquals(
    detectOrchestratorUsed([
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'exit_plan_mode' }] },
    ], 'gemini-4-neon-medium'),
    true,
    'Plan/execute mode tool call',
  );
  assertEquals(
    detectOrchestratorUsed([
      { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [{ name: 'read_file' }] },
    ], 'gemini-4-neon-medium'),
    false,
    'Standard model without planning tools',
  );
}

function testDetectSwarmUsed() {
  assertEquals(
    detectSwarmUsed([
      { type: 'USER_INPUT', content: '/swarm build feature' },
    ]),
    true,
    'Slash swarm command in USER_INPUT',
  );
  assertEquals(
    detectSwarmUsed([
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'swarm' }] },
    ]),
    true,
    'Swarm tool call',
  );
  assertEquals(
    detectSwarmUsed([
      { type: 'USER_INPUT', content: 'Regular question about swarm docs' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file' }] },
    ]),
    false,
    'Non-swarm conversation',
  );
}

function testExtractTurnModelsAndSkipHelpers() {
  const steps = [
    { type: 'USER_INPUT', content: 'old turn' },
    { type: 'PLANNER_RESPONSE', model: 'claude-opus-5-5-high' },
    { type: 'USER_INPUT', content: 'current turn' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [{ name: 'exit_plan_mode' }] },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-low', tool_calls: [{ name: 'read_file' }] },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-low' },
  ];

  const models = extractTurnModels(steps);
  assertEquals(
    models,
    ['gemini-4-neon-medium', 'gemini-4-hydrogen-low'],
    'Extracts deduplicated models from current user turn only',
  );
  const skipped = ['gemini-4-hydrogen-low'];
  assertEquals(shouldSkipTurnModels(models, skipped), false, 'Mixed turn is not skipped');
  assertEquals(
    selectPrimaryTurnModel(models, '', skipped),
    'gemini-4-neon-medium',
    'Selects first non-skipped model as primary',
  );

  assertEquals(
    extractTurnModels([{ type: 'USER_INPUT', content: 'no planner yet' }], 'gemini-4-hydrogen-low'),
    ['gemini-4-hydrogen-low'],
    'Falls back to fallbackModel when no PLANNER_RESPONSE exists',
  );
  assertEquals(
    shouldSkipTurnModels(['gemini-4-hydrogen-low'], skipped),
    true,
    'Pure skip turn returns true',
  );
  assertEquals(
    shouldSkipTurnModels(['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium'], skipped),
    false,
    'Turn with Hydrogen Medium is not skipped',
  );
  assertEquals(shouldSkipTurnModels([], skipped), false, 'Empty model list is not skipped');
  assertEquals(
    selectPrimaryTurnModel(['gemini-4-hydrogen-low'], '', skipped),
    'gemini-4-hydrogen-low',
    'Falls back to first model when all are skipped',
  );

  const wakeupSteps = [
    { type: 'USER_INPUT', content: 'earlier turn' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [] },
    { type: 'ERROR_MESSAGE', error: 'Quota: 81.8%' },
    { type: 'SYSTEM_MESSAGE', content: '[Notice] server restart' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-low', tool_calls: [] },
  ];
  const wakeupModels = extractTurnModels(wakeupSteps);
  assertEquals(
    wakeupModels,
    ['gemini-4-hydrogen-low'],
    'Wakeup SYSTEM_MESSAGE isolates new turn models from prior completed turn',
  );
  assertEquals(
    shouldSkipTurnModels(wakeupModels, skipped),
    true,
    'Pure Hydrogen Low wakeup turn is skipped',
  );

  const mixedPlanExecuteSteps = [
    { type: 'USER_INPUT', content: 'plan and execute' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', tool_calls: [{ name: 'exit_plan_mode' }] },
    { type: 'GENERIC', content: 'Plan mode is off.' },
    { type: 'SYSTEM_MESSAGE', content: 'Plan mode is off: execute' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-medium', tool_calls: [] },
  ];
  assertEquals(
    extractTurnModels(mixedPlanExecuteSteps),
    ['gemini-4-neon-medium', 'gemini-4-hydrogen-medium'],
    'Mid-turn Plan mode is off SYSTEM_MESSAGE keeps Plan and Execute models together',
  );
}

function testExtractContextTokens() {
  assertEquals(extractContextTokens(null), null);
  assertEquals(extractContextTokens({ type: 'PLANNER_RESPONSE' }), null);
  assertEquals(
    extractContextTokens({ type: 'PLANNER_RESPONSE', input_tokens: 0, cache_read_tokens: 0 }),
    null,
  );
  assertEquals(
    extractContextTokens({ type: 'PLANNER_RESPONSE', input_tokens: 23916, cache_read_tokens: 0 }),
    23916,
  );
  assertEquals(
    extractContextTokens({ type: 'PLANNER_RESPONSE', input_tokens: 9088, cache_read_tokens: 23917 }),
    33005,
  );
  assertEquals(
    extractContextTokens({ type: 'PLANNER_RESPONSE', cache_read_tokens: 50000 }),
    50000,
  );
}

function testExtractTurnContextInfoDetectsDeltaAndCacheHitOrMiss() {
  const turn1 = [
    { type: 'USER_INPUT', content: 'first' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', input_tokens: 23916, cache_read_tokens: 0 },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', input_tokens: 2895, cache_read_tokens: 54257 },
  ];
  assertEquals(
    extractTurnContextInfo(turn1, turn1[2]),
    {
      contextTokens: 57152,
      contextDeltaTokens: null,
      cacheHit: null,
      cacheHitPct: null,
    },
    'First turn has no delta or cache-hit status',
  );

  const warmTurn2 = [
    ...turn1,
    { type: 'USER_INPUT', content: 'second warm' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', input_tokens: 2901, cache_read_tokens: 55105 },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', input_tokens: 2899, cache_read_tokens: 67581 },
  ];
  assertEquals(
    extractTurnContextInfo(warmTurn2, warmTurn2[5]),
    {
      contextTokens: 70480,
      contextDeltaTokens: 13328,
      cacheHit: true,
      cacheHitPct: 95,
    },
    'Warm second turn reports growth and cache hit from its first planner step',
  );

  const coldTurn3 = [
    ...warmTurn2,
    { type: 'USER_INPUT', content: 'third cold' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', input_tokens: 71305, cache_read_tokens: 0 },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium', input_tokens: 1500, cache_read_tokens: 71305 },
  ];
  assertEquals(
    extractTurnContextInfo(coldTurn3, coldTurn3[8]),
    {
      contextTokens: 72805,
      contextDeltaTokens: 2325,
      cacheHit: false,
      cacheHitPct: 0,
    },
    'Cold third turn reports miss from its first step even if a later step hits cache',
  );
}

export function runTranscriptTests() {
  return runTests(import.meta.url, [
    testParseTranscriptLinesSkipsMalformedAndEmptyLines,
    testIsWaitingForUserInputTrueOnFinalPlannerResponseWithoutToolCalls,
    testIsWaitingForUserInputFalseWhenPlannerHasToolCallsAndTrailingGeneric,
    testIsWaitingForUserInputFalseWhenPlannerHasToolCallsWithoutTrailingSteps,
    testIsWaitingForUserInputFalseOnUserInputOnlyOrEmpty,
    testIsStartOfUserTurn,
    testResolveActiveModelPrefersPlannerStepModel,
    testIsSkippedModelMatchesConfiguredModels,
    testLoadSkippedModelsReadsConfigSafely,
    testExtractTurnModelsAndSkipHelpers,
    testDetectOrchestratorUsed,
    testDetectSwarmUsed,
    testExtractContextTokens,
    testExtractTurnContextInfoDetectsDeltaAndCacheHitOrMiss,
  ]);
}
