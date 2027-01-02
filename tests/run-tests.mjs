import { runAutoResetModelTests } from './auto-reset-model.test.mjs';
import { runCacheLogTests } from './cache-log.test.mjs';
import { runQuotaHookTests } from './quota-hook.test.mjs';
import { runQuotaLogTests } from './quota-log.test.mjs';
import { runQuotaPaceTests } from './quota-pace.test.mjs';
import { runStateTests } from './state.test.mjs';
import { runTranscriptTests } from './transcript.test.mjs';
import { runUsageFormatTests } from './usage-format.test.mjs';

const suites = [
  runTranscriptTests(),
  runUsageFormatTests(),
  runStateTests(),
  runQuotaLogTests(),
  runQuotaPaceTests(),
  runCacheLogTests(),
  runAutoResetModelTests(),
  await runQuotaHookTests(),
];

let totalPassed = 0;
let totalFailed = 0;

for (const result of suites) {
  totalPassed += result.passed;
  totalFailed += result.failed;
  console.log(
    `${result.fileName}: ${result.passed} passed, ${result.failed} failed`,
  );
}

if (totalFailed > 0) {
  console.error(`Summary: ${totalFailed} test(s) failed.`);
  process.exit(1);
}

console.log(`All ${totalPassed} tests passed.`);
