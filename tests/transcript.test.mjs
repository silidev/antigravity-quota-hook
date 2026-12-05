import {
  detectOrchestratorUsed,
  detectSwarmUsed,
  isSkippedModel,
  isWaitingForUserInput,
  parseTranscriptLines,
  resolveActiveModel,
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

function testResolveActiveModelPrefersPlannerStepModel() {
  const model = resolveActiveModel(
    { modelName: 'auto' },
    { model: 'gemini-4-neon-high' },
  );
  assertEquals(model, 'gemini-4-neon-high');

  const fallback = resolveActiveModel({ modelName: 'gemini-4-hydrogen-low' }, {});
  assertEquals(fallback, 'gemini-4-hydrogen-low');
}

function testIsSkippedModelMatchesAllHydrogenTiersOnly() {
  assertEquals(isSkippedModel('gemini-4-hydrogen-low'), true);
  assertEquals(isSkippedModel('gemini-4-hydrogen-medium'), true);
  assertEquals(isSkippedModel('gemini-4-hydrogen-high'), true);
  assertEquals(isSkippedModel('gemini-4-hydrogen-xhigh'), true);
  assertEquals(isSkippedModel('Gemini 4 Hydrogen (Low)'), true);

  assertEquals(isSkippedModel('gemini-4-neon-high'), false);
  assertEquals(isSkippedModel('gemini-4-carbon-medium'), false);
  assertEquals(isSkippedModel('claude-opus-5-5-high'), false);
  assertEquals(isSkippedModel(''), false);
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

export function runTranscriptTests() {
  return runTests(import.meta.url, [
    testParseTranscriptLinesSkipsMalformedAndEmptyLines,
    testIsWaitingForUserInputTrueOnFinalPlannerResponseWithoutToolCalls,
    testIsWaitingForUserInputFalseWhenPlannerHasToolCallsAndTrailingGeneric,
    testIsWaitingForUserInputFalseWhenPlannerHasToolCallsWithoutTrailingSteps,
    testIsWaitingForUserInputFalseOnUserInputOnlyOrEmpty,
    testResolveActiveModelPrefersPlannerStepModel,
    testIsSkippedModelMatchesAllHydrogenTiersOnly,
    testDetectOrchestratorUsed,
    testDetectSwarmUsed,
  ]);
}
