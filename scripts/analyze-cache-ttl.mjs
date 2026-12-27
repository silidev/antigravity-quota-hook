import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const GAP_BUCKETS = [
  { label: '0-1 min', min: 0, max: 1 },
  { label: '1-2 min', min: 1, max: 2 },
  { label: '2-3 min', min: 2, max: 3 },
  { label: '3-5 min', min: 3, max: 5 },
  { label: '5-10 min', min: 5, max: 10 },
  { label: '10-15 min', min: 10, max: 15 },
  { label: '15-30 min', min: 15, max: 30 },
  { label: '30-60 min', min: 30, max: 60 },
  { label: '60-120 min', min: 60, max: 120 },
  { label: '120+ min', min: 120, max: Infinity },
];

function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

function summarize(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  const med = sorted[Math.floor(sorted.length / 2)];
  return { n: sorted.length, mean, med };
}

function printGapTable(title, rows) {
  console.log(`\n=== ${title} (n=${rows.length}) ===`);
  console.log('Gap Bucket  |   n | mean pp | med pp | mean pp/100KB | mean dur(m)');
  for (const b of GAP_BUCKETS) {
    const sub = rows.filter((r) => r.idleGapMin >= b.min && r.idleGapMin < b.max);
    const st = summarize(sub.map((r) => r.costPp));
    if (!st) continue;
    const withSize = sub.filter((r) => r.transcriptBytes > 1024);
    const norm = withSize.length
      ? (
          withSize.reduce((a, r) => a + r.costPp / (r.transcriptBytes / 102400), 0) /
          withSize.length
        ).toFixed(3)
      : '  n/a';
    const avgDur = sub.reduce((a, r) => a + r.turnDurMin, 0) / sub.length;
    console.log(
      `${b.label.padEnd(11)} | ${String(st.n).padStart(3)} | ${st.mean.toFixed(3).padStart(7)} | ${st.med.toFixed(3).padStart(6)} | ${String(norm).padStart(13)} | ${avgDur.toFixed(2).padStart(11)}`,
    );
  }
}

function parseRows(filePath) {
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const vals = parseCsvLine(line);
    const obj = {};
    header.forEach((key, idx) => {
      obj[key] = vals[idx] ?? '';
    });
    return {
      localHour: Number(obj.local_hour),
      model: obj.model,
      modelChanged: obj.model_changed === 'true',
      idleGapMin: obj.idle_gap_min === '' ? NaN : Number(obj.idle_gap_min),
      turnDurMin: obj.turn_dur_min === '' ? NaN : Number(obj.turn_dur_min),
      costPp: obj.cost_pp === '' ? NaN : Number(obj.cost_pp),
      isIsolated: obj.is_isolated === 'true',
      sameReset: obj.same_reset === 'true',
      transcriptBytes: Number(obj.transcript_bytes) || 0,
    };
  });
}

function resolveLogFile() {
  const argIdx = process.argv.indexOf('--file');
  if (argIdx >= 0 && process.argv[argIdx + 1]) {
    return path.resolve(process.argv[argIdx + 1]);
  }
  const stateDir = process.env.PLUGIN_DATA?.trim() || path.join(PLUGIN_ROOT, '.state');
  return path.join(stateDir, 'logs', 'cache-ttl-log.csv');
}

const logFile = resolveLogFile();
if (!existsSync(logFile)) {
  console.log(`No cache-ttl-log.csv found yet at: ${logFile}`);
  console.log('Send a few chat turns first so the hook starts collecting data.');
  process.exit(0);
}

const allRows = parseRows(logFile);
const followUps = allRows.filter(
  (r) =>
    r.isIsolated &&
    r.sameReset &&
    !r.modelChanged &&
    Number.isFinite(r.idleGapMin) &&
    Number.isFinite(r.costPp) &&
    r.costPp >= 0 &&
    r.costPp <= 10,
);

console.log(`File: ${logFile}`);
console.log(`Total rows: ${allRows.length} | Clean same-model isolated follow-ups: ${followUps.length}`);
printGapTable('ALL same-model isolated (cost >= 0)', followUps);

const counts = {};
for (const r of followUps) counts[r.model] = (counts[r.model] || 0) + 1;
for (const [model, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
  if (count >= 10) {
    printGapTable(`MODEL: ${model}`, followUps.filter((r) => r.model === model));
  }
}

console.log('\n=== Time of Day (local hour) ===');
for (const [label, minH, maxH] of [
  ['00-06', 0, 6],
  ['06-12', 6, 12],
  ['12-18', 12, 18],
  ['18-24', 18, 24],
]) {
  const sub = followUps.filter((r) => r.localHour >= minH && r.localHour < maxH);
  const sShort = summarize(sub.filter((r) => r.idleGapMin < 5).map((r) => r.costPp));
  const sMid = summarize(sub.filter((r) => r.idleGapMin >= 5 && r.idleGapMin < 30).map((r) => r.costPp));
  const sLong = summarize(sub.filter((r) => r.idleGapMin >= 30).map((r) => r.costPp));
  const fmt = (s) => (s ? `${s.mean.toFixed(3)} (n=${s.n})` : 'n/a');
  console.log(`${label}: <5m=${fmt(sShort)} | 5-30m=${fmt(sMid)} | >=30m=${fmt(sLong)}`);
}
