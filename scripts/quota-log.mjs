import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const CSV_HEADER =
  'timestamp,event,conversation_name,conversation_id,group,model,orchestrator,swarm,weekly_remaining_pct,delta_pp,elapsed_min,reset_time';

const RESET_TIME_JUMP_MS = 12 * 60 * 60 * 1000;
const REMAINING_JUMP_THRESHOLD = 0.01;

/**
 * Escapes a single CSV field according to RFC 4180.
 */
export function escapeCsvField(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Detects a real weekly quota reset (ignores minor reset_time drift).
 */
export function isWeeklyQuotaReset(prevWeekly, currWeekly) {
  if (!prevWeekly || !currWeekly) {
    return false;
  }

  if (
    typeof prevWeekly.remainingFraction === 'number' &&
    typeof currWeekly.remainingFraction === 'number' &&
    currWeekly.remainingFraction > prevWeekly.remainingFraction + REMAINING_JUMP_THRESHOLD
  ) {
    return true;
  }

  if (prevWeekly.resetTime && currWeekly.resetTime) {
    const prevMs = new Date(prevWeekly.resetTime).getTime();
    const currMs = new Date(currWeekly.resetTime).getTime();
    if (
      !Number.isNaN(prevMs) &&
      !Number.isNaN(currMs) &&
      Math.abs(currMs - prevMs) > RESET_TIME_JUMP_MS
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Builds a timestamped log filename for a new quota period.
 */
export function buildLogFileName(measuredAtIso, existingPath = '') {
  const date = measuredAtIso ? new Date(measuredAtIso) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const yyyy = safeDate.getFullYear();
  const mm = String(safeDate.getMonth() + 1).padStart(2, '0');
  const dd = String(safeDate.getDate()).padStart(2, '0');
  const hh = String(safeDate.getHours()).padStart(2, '0');
  const min = String(safeDate.getMinutes()).padStart(2, '0');
  const ss = String(safeDate.getSeconds()).padStart(2, '0');

  const datePrefix = `quota-log-${yyyy}-${mm}-${dd}`;
  const existingBase = existingPath ? path.basename(existingPath) : '';
  const dayName = `${datePrefix}.csv`;
  if (!existingBase.startsWith(datePrefix)) {
    return dayName;
  }
  const minName = `${datePrefix}_${hh}-${min}.csv`;
  if (existingBase !== minName) {
    return minName;
  }
  return `${datePrefix}_${hh}-${min}-${ss}.csv`;
}

/**
 * Resolves the active log file path, rotating to a new file on weekly reset.
 */
export function resolveActiveLogPath(logsDir, currentLogFile, didReset, measuredAtIso) {
  if (!didReset && typeof currentLogFile === 'string' && currentLogFile.trim()) {
    return currentLogFile;
  }
  const fileName = buildLogFileName(measuredAtIso, currentLogFile || '');
  return path.join(logsDir, fileName);
}

/**
 * Formats one measurement entry as a CSV line.
 */
export function formatLogCsvRow(entry) {
  const fields = [
    entry.timestamp ?? '',
    entry.event ?? '',
    entry.conversationName ?? '',
    entry.conversationId ?? '',
    entry.groupName ?? '',
    entry.model ?? '',
    entry.orchestrator ? 'true' : 'false',
    entry.swarm ? 'true' : 'false',
    typeof entry.weeklyRemainingPct === 'number'
      ? entry.weeklyRemainingPct.toFixed(1)
      : '',
    typeof entry.deltaPp === 'number' ? entry.deltaPp.toFixed(1) : '',
    typeof entry.elapsedMin === 'number' ? entry.elapsedMin.toFixed(1) : '',
    entry.resetTime ?? '',
  ];
  return fields.map(escapeCsvField).join(',');
}

/**
 * Appends a measurement row to the CSV log file, writing the header if new.
 */
export function appendQuotaLogRow(logFilePath, entry) {
  mkdirSync(path.dirname(logFilePath), { recursive: true });
  const needsHeader = !existsSync(logFilePath);
  const line = formatLogCsvRow(entry);
  const payload = needsHeader ? `${CSV_HEADER}\n${line}\n` : `${line}\n`;
  appendFileSync(logFilePath, payload, 'utf8');
}

/**
 * Fetches the human-readable conversation title via local ConversationService.
 * Falls back cleanly to conversationId if the service is unreachable.
 */
export async function fetchConversationName(conversationId, env = process.env) {
  if (typeof conversationId !== 'string' || !conversationId.trim()) {
    return '';
  }
  const lsAddress = env?.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = env?.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddress || !csrfToken) {
    return conversationId;
  }

  try {
    const response = await fetch(
      `http://${lsAddress}/product.v1.ConversationService/GetConversation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrfToken,
        },
        body: JSON.stringify({ conversationId }),
        signal: AbortSignal.timeout(1500),
      },
    );
    if (!response.ok) {
      return conversationId;
    }
    const data = await response.json();
    const title = data?.annotations?.title?.trim();
    if (title) {
      return title;
    }
    const summary = data?.state?.summary?.replace(/\s+/g, ' ').trim();
    if (summary) {
      return summary.length > 80 ? `${summary.slice(0, 77)}...` : summary;
    }
  } catch {
    // Fallback to conversationId on timeout or network error
  }
  return conversationId;
}
