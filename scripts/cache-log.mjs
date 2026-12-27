import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { getCurrentTurnSteps, isTurnBoundaryStep } from './transcript.mjs';

export const CACHE_CSV_HEADER =
  'timestamp_start,timestamp_end,local_hour,day_of_week,conversation_id,group,prev_model,model,model_changed,orchestrator,swarm,idle_gap_min,turn_dur_min,remaining_frac_start,remaining_frac_end,cost_pp,is_isolated,same_reset,transcript_bytes,turn_index,turn_steps,turn_tool_calls';

const MAX_CONVERSATION_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function escapeCsv(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/**
 * Extracts compact context/size metrics for the current turn from transcript steps.
 */
export function extractTranscriptMetrics(steps, transcriptPath) {
  let transcriptBytes = 0;
  if (typeof transcriptPath === 'string' && transcriptPath.trim()) {
    try {
      transcriptBytes = statSync(transcriptPath).size;
    } catch {
      transcriptBytes = 0;
    }
  }

  const safeSteps = Array.isArray(steps) ? steps : [];
  let turnIndex = 0;
  for (let i = 0; i < safeSteps.length; i += 1) {
    if (isTurnBoundaryStep(safeSteps, i)) {
      turnIndex += 1;
    }
  }

  const turnSteps = getCurrentTurnSteps(safeSteps);
  let turnToolCalls = 0;
  for (const step of turnSteps) {
    if (step?.type === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
      turnToolCalls += step.tool_calls.length;
    }
  }

  return {
    transcriptBytes,
    turnIndex,
    turnSteps: turnSteps.length,
    turnToolCalls,
  };
}

/**
 * Removes stale conversation tracking entries so quota-state.json stays small.
 */
export function pruneConversations(conversations, nowIso) {
  const nowMs = Date.parse(nowIso);
  if (!conversations || typeof conversations !== 'object' || Number.isNaN(nowMs)) {
    return {};
  }
  const kept = {};
  for (const [cid, entry] of Object.entries(conversations)) {
    const refIso = entry?.activeStart?.timestamp || entry?.lastEndAt || '';
    const refMs = Date.parse(refIso);
    if (!Number.isNaN(refMs) && nowMs - refMs <= MAX_CONVERSATION_AGE_MS) {
      kept[cid] = entry;
    }
  }
  return kept;
}

/**
 * Records a turn_start snapshot in state for cache-TTL gap/cost calculation.
 */
export function recordCacheTurnStart(state, payload) {
  const { conversationId, groupName, model, remainingFraction, resetTime, timestamp } =
    payload;
  state.groupSeq = state.groupSeq && typeof state.groupSeq === 'object' ? state.groupSeq : {};
  const nextSeq = (Number(state.groupSeq[groupName]) || 0) + 1;
  state.groupSeq[groupName] = nextSeq;

  if (!conversationId) {
    return;
  }
  state.conversations = pruneConversations(state.conversations, timestamp);
  const existing = state.conversations[conversationId] ?? {};
  state.conversations[conversationId] = {
    ...existing,
    activeStart: {
      timestamp,
      groupName,
      model,
      remainingFraction,
      resetTime,
      groupSeq: nextSeq,
    },
  };
}

/**
 * Computes a cache-TTL row on turn_end and updates conversation state.
 * Returns null if no matching turn_start exists for this conversation and group.
 */
export function recordCacheTurnEnd(state, payload) {
  const {
    conversationId,
    groupName,
    model,
    remainingFraction,
    resetTime,
    timestamp,
    orchestrator,
    swarm,
    transcriptMetrics,
  } = payload;

  state.groupSeq = state.groupSeq && typeof state.groupSeq === 'object' ? state.groupSeq : {};
  const nextSeq = (Number(state.groupSeq[groupName]) || 0) + 1;
  state.groupSeq[groupName] = nextSeq;

  if (!conversationId) {
    return null;
  }

  state.conversations = pruneConversations(state.conversations, timestamp);
  const existing = state.conversations[conversationId] ?? {};
  const start = existing.activeStart ?? null;
  const prevEndAt = existing.lastEndAt ?? '';
  const prevEndModel = existing.lastEndModel ?? '';
  const prevEndGroup = existing.lastEndGroup ?? '';

  state.conversations[conversationId] = {
    lastEndAt: timestamp,
    lastEndModel: model,
    lastEndGroup: groupName,
  };

  if (!start || start.groupName !== groupName) {
    return null;
  }

  const startMs = Date.parse(start.timestamp);
  const endMs = Date.parse(timestamp);
  const prevEndMs = prevEndGroup === groupName ? Date.parse(prevEndAt) : NaN;
  const idleGapMin =
    !Number.isNaN(prevEndMs) && !Number.isNaN(startMs) && startMs >= prevEndMs
      ? (startMs - prevEndMs) / 60_000
      : null;
  const turnDurMin =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs
      ? (endMs - startMs) / 60_000
      : null;

  const hasFracs =
    typeof start.remainingFraction === 'number' && typeof remainingFraction === 'number';
  const costPp = hasFracs ? (start.remainingFraction - remainingFraction) * 100 : null;
  const startDate = new Date(startMs);

  return {
    timestampStart: start.timestamp,
    timestampEnd: timestamp,
    localHour: Number.isNaN(startDate.getTime()) ? '' : startDate.getHours(),
    dayOfWeek: Number.isNaN(startDate.getTime()) ? '' : startDate.getDay(),
    conversationId,
    groupName,
    prevModel: prevEndGroup === groupName ? prevEndModel : '',
    model,
    modelChanged: prevEndGroup === groupName && Boolean(prevEndModel) && prevEndModel !== model,
    orchestrator: Boolean(orchestrator),
    swarm: Boolean(swarm),
    idleGapMin,
    turnDurMin,
    remainingFracStart: start.remainingFraction,
    remainingFracEnd: remainingFraction,
    costPp,
    isIsolated: nextSeq === Number(start.groupSeq) + 1,
    sameReset: Boolean(start.resetTime && resetTime && start.resetTime === resetTime),
    transcriptBytes: transcriptMetrics?.transcriptBytes ?? 0,
    turnIndex: transcriptMetrics?.turnIndex ?? 0,
    turnSteps: transcriptMetrics?.turnSteps ?? 0,
    turnToolCalls: transcriptMetrics?.turnToolCalls ?? 0,
  };
}

/**
 * Formats one cache-TTL entry as a CSV row.
 */
export function formatCacheCsvRow(entry) {
  const num = (val, digits) => (typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : '');
  const fields = [
    entry.timestampStart ?? '',
    entry.timestampEnd ?? '',
    entry.localHour ?? '',
    entry.dayOfWeek ?? '',
    entry.conversationId ?? '',
    entry.groupName ?? '',
    entry.prevModel ?? '',
    entry.model ?? '',
    entry.modelChanged ? 'true' : 'false',
    entry.orchestrator ? 'true' : 'false',
    entry.swarm ? 'true' : 'false',
    num(entry.idleGapMin, 2),
    num(entry.turnDurMin, 2),
    num(entry.remainingFracStart, 6),
    num(entry.remainingFracEnd, 6),
    num(entry.costPp, 4),
    entry.isIsolated ? 'true' : 'false',
    entry.sameReset ? 'true' : 'false',
    entry.transcriptBytes ?? 0,
    entry.turnIndex ?? 0,
    entry.turnSteps ?? 0,
    entry.turnToolCalls ?? 0,
  ];
  return fields.map(escapeCsv).join(',');
}

/**
 * Appends a cache-TTL measurement row to cache-ttl-log.csv.
 */
export function appendCacheLogRow(logFilePath, entry) {
  if (!entry) {
    return;
  }
  mkdirSync(path.dirname(logFilePath), { recursive: true });
  const needsHeader = !existsSync(logFilePath);
  const line = formatCacheCsvRow(entry);
  const payload = needsHeader ? `${CACHE_CSV_HEADER}\n${line}\n` : `${line}\n`;
  appendFileSync(logFilePath, payload, 'utf8');
}
