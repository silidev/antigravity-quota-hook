import { runStateTests } from './state.test.mjs';
import { runTranscriptTests } from './transcript.test.mjs';
import { runUsageFormatTests } from './usage-format.test.mjs';

const suites = [runTranscriptTests(), runUsageFormatTests(), runStateTests()];

let totalPassed = 0;
let totalFailed = 0;

for (const result of suites) {
  totalPassed += result.passed;
  totalFailed += result.failed;
  console.log(
    `${result.fileName}: ${result.passed} bestanden, ${result.failed} fehlgeschlagen`,
  );
}

if (totalFailed > 0) {
  console.error(`Gesamtergebnis: ${totalFailed} Test(s) fehlgeschlagen.`);
  process.exit(1);
}

console.log(`Alle ${totalPassed} Tests bestanden.`);
