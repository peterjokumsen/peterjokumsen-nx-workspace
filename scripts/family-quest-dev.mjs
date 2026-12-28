#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BACKEND_COMMAND = [
  'pnpm',
  'exec',
  'nx',
  'run',
  'family-quest-local-dev:serve-local-staging',
];
export const DEFAULT_FRONTEND_COMMAND = [
  'pnpm',
  'exec',
  'nx',
  'run',
  'family-quest:serve:staging-local',
];
export const DEFAULT_BACKEND_HEALTH_URL = 'http://127.0.0.1:3333/healthz';
export const DEFAULT_FRONTEND_URL = 'http://127.0.0.1:4200/';
const DEFAULT_READY_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const SHUTDOWN_GRACE_MS = 3_000;

const SENSITIVE_ENV_PATTERN =
  /(?:GOOGLE_|FAMILY_QUEST_|TOKEN|SECRET|PASSWORD|CREDENTIAL|PRIVATE_KEY|SERVICE_ACCOUNT|API_KEY)/i;

export function sanitizeChildEnvironment(env = process.env) {
  const sanitized = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || SENSITIVE_ENV_PATTERN.test(key)) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function terminateProcessTree(child, graceMs = SHUTDOWN_GRACE_MS) {
  if (
    child === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null
  ) {
    return;
  }
  const exited = new Promise((resolve) => {
    child.once('exit', resolve);
  });
  const signalTree = (signal) => {
    try {
      if (process.platform !== 'win32' && child.pid !== undefined) {
        process.kill(-child.pid, signal);
        return;
      }
    } catch {
      // Fall back to the direct child below.
    }
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  };
  signalTree('SIGTERM');
  const timedOut = await Promise.race([
    exited.then(() => false),
    sleep(graceMs).then(() => true),
  ]);
  if (timedOut) {
    signalTree('SIGKILL');
    await exited;
  }
}

function startChild(role, command, options) {
  const [executable, ...args] = command;
  if (executable === undefined) {
    throw new Error(`Missing ${role} command.`);
  }
  const child = options.spawnImpl(executable, args, {
    cwd: options.cwd,
    env: options.env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let spawnError;
  const exit = new Promise((resolve) => {
    const finish = (code, signal) => {
      resolve({ code, signal, error: spawnError });
    };
    child.once('exit', (code, signal) => finish(code, signal));
    child.once('error', (error) => {
      spawnError = error;
      finish(127, null);
    });
  });
  child.stdout?.on?.('data', (chunk) => {
    options.stdout.write(chunk);
  });
  child.stderr?.on?.('data', (chunk) => {
    options.stderr.write(chunk);
  });
  return { role, child, exit };
}

async function waitForHttpReady({
  url,
  fetchImpl,
  timeoutMs,
  pollIntervalMs,
  checkFailure,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    const failure = checkFailure();
    if (failure !== undefined) {
      return { ok: false, reason: failure };
    }
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        cache: 'no-store',
      });
      if (response?.ok) {
        return { ok: true };
      }
      lastError = `HTTP ${response?.status ?? 'unknown'}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(pollIntervalMs);
  }
  return {
    ok: false,
    reason: `timed out waiting for ${url} (${lastError})`,
  };
}

export async function runFamilyQuestDev(options = {}) {
  const spawnImpl = options.spawnImpl ?? spawn;
  const fetchImpl = options.fetchImpl ?? fetch;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const signalSource = options.signalSource ?? process;
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const backendCommand = options.backendCommand ?? DEFAULT_BACKEND_COMMAND;
  const frontendCommand = options.frontendCommand ?? DEFAULT_FRONTEND_COMMAND;
  const backendHealthUrl =
    options.backendHealthUrl ?? DEFAULT_BACKEND_HEALTH_URL;
  const frontendUrl = options.frontendUrl ?? DEFAULT_FRONTEND_URL;
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const parentEnv = options.env ?? process.env;
  const childEnv = sanitizeChildEnvironment(parentEnv);
  const childOptions = {
    spawnImpl,
    cwd: workspaceRoot,
    env: childEnv,
    stdout,
    stderr,
  };

  let backend;
  let frontend;
  let stopping = false;
  let signalReceived = false;
  let resolveSignal;
  const signalPromise = new Promise((resolve) => {
    resolveSignal = resolve;
  });
  const handleSignal = () => {
    signalReceived = true;
    resolveSignal();
  };
  signalSource.on?.('SIGINT', handleSignal);
  signalSource.on?.('SIGTERM', handleSignal);

  const cleanup = async () => {
    await Promise.all([
      terminateProcessTree(backend?.child),
      terminateProcessTree(frontend?.child),
    ]);
  };
  const removeSignalHandlers = () => {
    signalSource.off?.('SIGINT', handleSignal);
    signalSource.off?.('SIGTERM', handleSignal);
  };

  try {
    backend = startChild('backend', backendCommand, childOptions);
    let backendExit;
    void backend.exit.then((result) => {
      backendExit = result;
    });
    const backendReady = await Promise.race([
      waitForHttpReady({
        url: backendHealthUrl,
        fetchImpl,
        timeoutMs: readyTimeoutMs,
        pollIntervalMs,
        checkFailure: () => {
          if (signalReceived) {
            return 'shutdown requested';
          }
          if (backendExit !== undefined) {
            return `backend process exited before readiness (code ${backendExit.code ?? 'unknown'})`;
          }
          return undefined;
        },
      }),
      signalPromise.then(() => ({ ok: false, reason: 'shutdown requested' })),
    ]);
    if (!backendReady.ok) {
      if (!signalReceived) {
        stderr.write(
          `Family Quest staging dev could not start backend: ${backendReady.reason}\n`,
        );
      }
      await cleanup();
      return signalReceived ? 0 : 1;
    }

    frontend = startChild('frontend', frontendCommand, childOptions);
    let frontendExit;
    void frontend.exit.then((result) => {
      frontendExit = result;
    });
    const frontendReady = await Promise.race([
      waitForHttpReady({
        url: frontendUrl,
        fetchImpl,
        timeoutMs: readyTimeoutMs,
        pollIntervalMs,
        checkFailure: () => {
          if (signalReceived) {
            return 'shutdown requested';
          }
          if (frontendExit !== undefined) {
            return `frontend process exited before readiness (code ${frontendExit.code ?? 'unknown'})`;
          }
          if (backendExit !== undefined) {
            return `backend process exited before frontend readiness (code ${backendExit.code ?? 'unknown'})`;
          }
          return undefined;
        },
      }),
      signalPromise.then(() => ({ ok: false, reason: 'shutdown requested' })),
    ]);
    if (!frontendReady.ok) {
      if (!signalReceived) {
        stderr.write(
          `Family Quest staging dev could not start frontend: ${frontendReady.reason}\n`,
        );
      }
      await cleanup();
      return signalReceived ? 0 : 1;
    }

    stdout.write(
      `Family Quest staging dev ready: ${frontendUrl}\n` +
        `Staging backend proxied at ${frontendUrl}api/ (read-only, loopback-only). Press Ctrl+C to stop both processes.\n`,
    );

    const outcome = await Promise.race([
      backend.exit.then((result) => ({
        kind: 'backend',
        code: result.code,
      })),
      frontend.exit.then((result) => ({
        kind: 'frontend',
        code: result.code,
      })),
      signalPromise.then(() => ({ kind: 'signal', code: 0 })),
    ]);
    if (stopping) {
      await cleanup();
      return 0;
    }
    stopping = true;
    if (outcome.kind !== 'signal') {
      stderr.write(
        `Family Quest staging dev stopped because the ${outcome.kind} process exited (code ${outcome.code ?? 'unknown'}).\n`,
      );
    }
    await cleanup();
    return outcome.kind === 'signal' ? 0 : 1;
  } finally {
    stopping = true;
    await cleanup();
    removeSignalHandlers();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runFamilyQuestDev()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(
        error instanceof Error
          ? error.message
          : 'Family Quest staging dev failed.',
      );
      process.exitCode = 1;
    });
}
