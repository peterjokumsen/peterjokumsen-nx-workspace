import { spawnSync } from 'node:child_process';
import { parseFlags, runCliMain } from '../ci/cli-args.mjs';

export const DEFAULT_RETRY_ATTEMPTS = 3;
export const DEFAULT_RETRY_DELAY_MS = 10_000;

export function defaultSleep(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export async function runWithRetries(
  operation,
  {
    attempts = DEFAULT_RETRY_ATTEMPTS,
    delayMs = DEFAULT_RETRY_DELAY_MS,
    sleep = defaultSleep,
  } = {},
) {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error('Retry attempts must be a positive integer.');
  }
  if (!Number.isInteger(delayMs) || delayMs < 0) {
    throw new Error('Retry delay must be a non-negative integer.');
  }
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await sleep(delayMs);
      }
    }
  }
  throw new Error(
    `Operation failed after ${attempts} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    { cause: lastError },
  );
}

function runCli(argv) {
  const separator = argv.indexOf('--');
  if (separator === -1 || separator === argv.length - 1) {
    throw new Error(
      'Usage: retry --attempts N --delay-ms MS -- <command> [args...]',
    );
  }
  const options = parseFlags(argv.slice(0, separator));
  const command = argv.slice(separator + 1);
  const attempts = Number(options.attempts ?? DEFAULT_RETRY_ATTEMPTS);
  const delayMs = Number(options.delayMs ?? DEFAULT_RETRY_DELAY_MS);
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error('Retry attempts must be a positive integer.');
  }

  let lastResult;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    lastResult = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
    if (lastResult.status === 0) {
      process.exitCode = 0;
      return;
    }
    if (attempt < attempts && Number.isInteger(delayMs) && delayMs > 0) {
      const sleepResult = spawnSync(
        process.execPath,
        ['-e', `setTimeout(() => {}, ${delayMs})`],
        {
          stdio: 'ignore',
        },
      );
      if (sleepResult.status !== 0) {
        throw new Error('Retry delay failed.');
      }
    }
  }
  console.error(`Command failed after ${attempts} attempts.`);
  process.exitCode = lastResult.status ?? 1;
}

runCliMain(import.meta.url, runCli);
