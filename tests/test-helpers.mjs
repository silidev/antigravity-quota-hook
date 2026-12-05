import path from 'node:path';
import { fileURLToPath } from 'node:url';

function deepEqual(a, b) {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (typeof a !== 'object') {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Strictly compares actual and expected values (deep comparison for objects/arrays).
 */
export function assertEquals(actual, expected, message = '') {
  if (!deepEqual(actual, expected)) {
    const prefix = message ? `${message} — ` : '';
    throw new Error(
      `${prefix}Expected: ${JSON.stringify(expected)}, received: ${JSON.stringify(actual)}`,
    );
  }
}

/**
 * Runs a list of named test functions and logs failures with test function name,
 * file name, and full absolute file path.
 */
export function runTests(fileUrl, testFunctions) {
  const fullPath = fileURLToPath(fileUrl);
  const fileName = path.basename(fullPath);
  let passed = 0;
  let failed = 0;

  for (const fn of testFunctions) {
    const testName = fn.name || '<anonymous>';
    try {
      fn();
      passed += 1;
    } catch (err) {
      failed += 1;
      const details = err instanceof Error ? err.message : String(err);
      console.error(
        `[FAIL] Function: ${testName} | File: ${fileName} | Path: ${fullPath}\n  -> ${details}`,
      );
    }
  }

  return { fileName, fullPath, passed, failed };
}

/**
 * Runs a list of named async test functions and logs failures with test function name,
 * file name, and full absolute file path.
 */
export async function runAsyncTests(fileUrl, testFunctions) {
  const fullPath = fileURLToPath(fileUrl);
  const fileName = path.basename(fullPath);
  let passed = 0;
  let failed = 0;

  for (const fn of testFunctions) {
    const testName = fn.name || '<anonymous>';
    try {
      await fn();
      passed += 1;
    } catch (err) {
      failed += 1;
      const details = err instanceof Error ? err.message : String(err);
      console.error(
        `[FAIL] Function: ${testName} | File: ${fileName} | Path: ${fullPath}\n  -> ${details}`,
      );
    }
  }

  return { fileName, fullPath, passed, failed };
}
