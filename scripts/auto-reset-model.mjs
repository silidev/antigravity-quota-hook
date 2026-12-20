import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'config.json',
);

export const DEFAULT_AUTO_RESET_CONFIG = Object.freeze({
  enabled: false,
  targetModel: 'Gemini Helium',
  targetLevel: 'Medium',
  switchScriptPath: '',
  onlyWhenForeground: true,
});

function readJsonObject(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Loads `autoResetModel` settings from config.json (optionally overridden by
 * sibling config.local.json), defaulting to disabled.
 */
export function loadAutoResetConfig(configPath = DEFAULT_CONFIG_PATH) {
  const baseRaw = readJsonObject(configPath)?.autoResetModel;
  const localPath = path.join(path.dirname(configPath), 'config.local.json');
  const localRaw = readJsonObject(localPath)?.autoResetModel;
  const merged = {
    ...(baseRaw && typeof baseRaw === 'object' ? baseRaw : {}),
    ...(localRaw && typeof localRaw === 'object' ? localRaw : {}),
  };

  return {
    enabled: merged.enabled === true,
    targetModel:
      typeof merged.targetModel === 'string' && merged.targetModel.trim()
        ? merged.targetModel.trim()
        : DEFAULT_AUTO_RESET_CONFIG.targetModel,
    targetLevel:
      typeof merged.targetLevel === 'string'
        ? merged.targetLevel.trim()
        : DEFAULT_AUTO_RESET_CONFIG.targetLevel,
    switchScriptPath:
      typeof merged.switchScriptPath === 'string' && merged.switchScriptPath.trim()
        ? merged.switchScriptPath.trim()
        : DEFAULT_AUTO_RESET_CONFIG.switchScriptPath,
    onlyWhenForeground: merged.onlyWhenForeground !== false,
  };
}

const PLANNER_MODEL_RE = /orchestrator|\bneon\b|\bcarbon\b|\bopus\b/i;

/**
 * Returns true when the finished turn should trigger an automatic switch back
 * to the configured lighter model.
 */
export function shouldAutoResetModel({
  config,
  turnModels = [],
  isPreInvocation = false,
  turnOrchestratorUsed = false,
} = {}) {
  if (isPreInvocation || !config?.enabled) {
    return false;
  }
  if (!config.targetModel || !config.switchScriptPath) {
    return false;
  }
  if (turnOrchestratorUsed) {
    return true;
  }
  return (
    Array.isArray(turnModels) &&
    turnModels.some((model) => typeof model === 'string' && PLANNER_MODEL_RE.test(model))
  );
}

function escapePsSingleQuoted(value) {
  return String(value ?? '').replace(/'/g, "''");
}

/**
 * Builds a PowerShell 5.1 command that optionally verifies Antigravity is the
 * foreground window before invoking Switch-AgyModel.ps1.
 */
export function buildForegroundSwitchCommand(config) {
  const scriptPath = escapePsSingleQuoted(config.switchScriptPath);
  const modelName = escapePsSingleQuoted(config.targetModel);
  const level = escapePsSingleQuoted(config.targetLevel ?? '');

  if (config.onlyWhenForeground) {
    return [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `if (-not (Test-Path '${scriptPath}')) { exit 0 }`,
      "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class AgyFgCheck { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); }'",
      '$hwnd = [AgyFgCheck]::GetForegroundWindow()',
      'if ($hwnd -eq [IntPtr]::Zero) { exit 0 }',
      '[uint32]$procId = 0',
      '[void][AgyFgCheck]::GetWindowThreadProcessId($hwnd, [ref]$procId)',
      '$proc = Get-Process -Id $procId -ErrorAction SilentlyContinue',
      "if (-not $proc -or $proc.ProcessName -ne 'Antigravity') { exit 0 }",
      `& '${scriptPath}' -ModelName '${modelName}' -Level '${level}' -WindowHandle "$($hwnd.ToInt64())"`,
    ].join('; ');
  }

  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `if (-not (Test-Path '${scriptPath}')) { exit 0 }`,
    `& '${scriptPath}' -ModelName '${modelName}' -Level '${level}'`,
  ].join('; ');
}

/**
 * Spawns the model switch command detached so the quota hook returns immediately.
 */
export function triggerAutoResetModel(config, spawnFn = spawn) {
  if (!config?.enabled || process.platform !== 'win32') {
    return false;
  }
  try {
    const command = buildForegroundSwitchCommand(config);
    const child = spawnFn(
      'powershell.exe',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', command],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    if (child && typeof child.unref === 'function') {
      child.unref();
    }
    return true;
  } catch {
    return false;
  }
}
