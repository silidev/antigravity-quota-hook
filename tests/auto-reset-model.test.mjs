import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_AUTO_RESET_CONFIG,
  buildForegroundSwitchCommand,
  loadAutoResetConfig,
  shouldAutoResetModel,
  triggerAutoResetModel,
} from '../scripts/auto-reset-model.mjs';
import { detectTurnOrchestratorUsed } from '../scripts/transcript.mjs';
import { assertEquals, runTests } from './test-helpers.mjs';

function testLoadAutoResetConfigDefaultsAndOverrides() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'quota-hook-autoreset-'));
  try {
    const missing = path.join(tmpDir, 'missing.json');
    assertEquals(loadAutoResetConfig(missing), DEFAULT_AUTO_RESET_CONFIG, 'Missing file defaults');

    const partialPath = path.join(tmpDir, 'partial.json');
    writeFileSync(
      partialPath,
      JSON.stringify({
        autoResetModel: { enabled: true, targetModel: 'Gemini Hydrogen', onlyWhenForeground: false },
      }),
      'utf8',
    );
    assertEquals(
      loadAutoResetConfig(partialPath),
      {
        enabled: true,
        targetModel: 'Gemini Hydrogen',
        targetLevel: 'Medium',
        switchScriptPath: DEFAULT_AUTO_RESET_CONFIG.switchScriptPath,
        onlyWhenForeground: false,
      },
      'Partial config merge',
    );
    const localPath = path.join(tmpDir, 'config.local.json');
    writeFileSync(
      localPath,
      JSON.stringify({
        autoResetModel: { targetLevel: 'Low', switchScriptPath: 'C:\\Local\\Switch.ps1' },
      }),
      'utf8',
    );
    assertEquals(
      loadAutoResetConfig(partialPath),
      {
        enabled: true,
        targetModel: 'Gemini Hydrogen',
        targetLevel: 'Low',
        switchScriptPath: 'C:\\Local\\Switch.ps1',
        onlyWhenForeground: false,
      },
      'Local override merge',
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testShouldAutoResetModelRules() {
  const enabledCfg = {
    ...DEFAULT_AUTO_RESET_CONFIG,
    enabled: true,
    switchScriptPath: 'C:\\Scripts\\Switch-AgyModel.ps1',
  };
  const disabledCfg = { ...DEFAULT_AUTO_RESET_CONFIG, enabled: false };

  assertEquals(
    shouldAutoResetModel({ config: disabledCfg, turnModels: ['gemini-4-neon-medium'] }),
    false,
    'Disabled config never triggers',
  );
  assertEquals(
    shouldAutoResetModel({
      config: enabledCfg,
      turnModels: ['gemini-4-neon-medium'],
      isPreInvocation: true,
    }),
    false,
    'PreInvocation never triggers',
  );
  assertEquals(
    shouldAutoResetModel({ config: enabledCfg, turnModels: ['gemini-helium-medium'] }),
    false,
    'Light model turn does not trigger',
  );
  assertEquals(
    shouldAutoResetModel({ config: enabledCfg, turnModels: ['gemini-4-neon-medium'] }),
    true,
    'Neon turn triggers reset',
  );
  assertEquals(
    shouldAutoResetModel({ config: enabledCfg, turnModels: ['gemini-pro-orchestrator-neon'] }),
    true,
    'Orchestrator model triggers reset',
  );
  assertEquals(
    shouldAutoResetModel({
      config: enabledCfg,
      turnModels: ['gemini-helium-medium'],
      turnOrchestratorUsed: true,
    }),
    true,
    'Plan hand-off flag triggers reset',
  );
}

function testDetectTurnOrchestratorUsedIsTurnScoped() {
  const steps = [
    { type: 'USER_INPUT', content: 'Plan this' },
    {
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-medium',
      tool_calls: [{ name: 'exit_plan_mode' }],
    },
    { type: 'GENERIC' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-medium' },
    { type: 'USER_INPUT', content: 'Small follow-up' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-helium-medium' },
  ];

  assertEquals(
    detectTurnOrchestratorUsed(steps, 'gemini-helium-medium'),
    false,
    'Earlier turn exit_plan_mode must not trigger later Helium turn',
  );
  assertEquals(
    detectTurnOrchestratorUsed(steps.slice(0, 4), 'gemini-4-hydrogen-medium'),
    true,
    'Current turn exit_plan_mode must be detected',
  );
}

function testBuildForegroundSwitchCommandAndTrigger() {
  const fgCfg = {
    enabled: true,
    targetModel: 'Gemini Helium',
    targetLevel: 'Medium',
    switchScriptPath: "C:\\Scripts\\Switch'Test.ps1",
    onlyWhenForeground: true,
  };
  const fgCmd = buildForegroundSwitchCommand(fgCfg);
  assertEquals(fgCmd.includes('GetForegroundWindow'), true, 'Includes foreground check');
  assertEquals(fgCmd.includes("Switch''Test.ps1"), true, 'Escapes single quotes');
  assertEquals(fgCmd.includes("-ModelName 'Gemini Helium'"), true, 'Includes target model');
  assertEquals(fgCmd.includes("-Level 'Medium'"), true, 'Includes target level');

  const noFgCmd = buildForegroundSwitchCommand({ ...fgCfg, onlyWhenForeground: false });
  assertEquals(noFgCmd.includes('GetForegroundWindow'), false, 'Omits foreground check when false');

  const calls = [];
  let unreffed = false;
  const triggered = triggerAutoResetModel(fgCfg, (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return {
      unref() {
        unreffed = true;
      },
    };
  });
  assertEquals(triggered, process.platform === 'win32', 'Returns true on win32');
  if (process.platform === 'win32') {
    assertEquals(calls.length, 1, 'Spawns once');
    assertEquals(calls[0].cmd, 'powershell.exe', 'Uses Windows PowerShell 5.1');
    assertEquals(calls[0].opts.detached, true, 'Spawns detached');
    assertEquals(unreffed, true, 'Calls unref');
  }
}

export function runAutoResetModelTests() {
  return runTests(import.meta.url, [
    testLoadAutoResetConfigDefaultsAndOverrides,
    testShouldAutoResetModelRules,
    testDetectTurnOrchestratorUsedIsTurnScoped,
    testBuildForegroundSwitchCommandAndTrigger,
  ]);
}
