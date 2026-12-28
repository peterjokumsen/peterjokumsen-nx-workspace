#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function isCiEnvironment(env) {
  const value = env.CI?.trim().toLowerCase();
  return Boolean(value) && value !== 'false' && value !== '0';
}

export function shouldSkipHuskyInstall(env = process.env, cwd = process.cwd()) {
  if (env.HUSKY === '0') {
    return true;
  }
  if (env.NODE_ENV === 'production') {
    return true;
  }
  if (isCiEnvironment(env)) {
    return true;
  }
  return !existsSync(join(cwd, '.git'));
}

export async function installHusky({
  env = process.env,
  cwd = process.cwd(),
  loadHusky = () => import('husky').then((module) => module.default),
  error = (message) => process.stderr.write(`${message}\n`),
} = {}) {
  if (shouldSkipHuskyInstall(env, cwd)) {
    return true;
  }

  let husky;
  try {
    husky = await loadHusky();
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    error(
      `Husky setup failed: unable to load husky (${detail}). Install dev dependencies and run pnpm install again.`,
    );
    return false;
  }

  if (typeof husky !== 'function') {
    error('Husky setup failed: the husky package did not export an installer.');
    return false;
  }

  try {
    const result = husky();
    if (result) {
      error(`Husky setup failed: ${result}`);
      return false;
    }
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    error(`Husky setup failed: ${detail}`);
    return false;
  }

  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const installed = await installHusky();
  if (!installed) {
    process.exitCode = 1;
  }
}
