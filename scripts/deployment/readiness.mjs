import { parseFlags, runCliMain } from '../ci/cli-args.mjs';
import { defaultSleep } from './retry.mjs';

export const DEFAULT_READINESS_ATTEMPTS = 60;
export const DEFAULT_READINESS_DELAY_MS = 2_000;

export async function checkUrlReadiness({
  url,
  attempts = DEFAULT_READINESS_ATTEMPTS,
  delayMs = DEFAULT_READINESS_DELAY_MS,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
}) {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error('Readiness attempts must be a positive integer.');
  }
  if (!Number.isInteger(delayMs) || delayMs < 0) {
    throw new Error('Readiness delay must be a non-negative integer.');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid deployment URL: ${String(url)}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Deployment URL must use HTTPS: ${url}`);
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
      });
      if (response.status >= 200 && response.status < 300) {
        return { reachable: true, attempts: attempt, url };
      }
    } catch {
      // Transient readiness failure; bounded retry below.
    }
    if (attempt < attempts) {
      await sleep(delayMs);
    }
  }
  throw new Error(`Deployment at ${url} did not become reachable in time.`);
}

async function runCli(argv) {
  const options = parseFlags(argv);
  if (!options.url) {
    throw new Error(
      'Usage: readiness --url https://... [--attempts N] [--delay-ms MS]',
    );
  }
  const result = await checkUrlReadiness({
    url: options.url,
    attempts: Number(options.attempts ?? DEFAULT_READINESS_ATTEMPTS),
    delayMs: Number(options.delayMs ?? DEFAULT_READINESS_DELAY_MS),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

runCliMain(import.meta.url, (argv) => {
  runCli(argv).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
});
