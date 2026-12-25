#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const [tool, ...args] = process.argv.slice(2);

if (!tool) {
  console.error('Usage: run-optional-tool.mjs <tool> [args...]');
  process.exit(1);
}

const finder = process.platform === 'win32' ? 'where' : 'which';
const found = spawnSync(finder, [tool], { stdio: 'ignore' });

if (found.status !== 0) {
  const message = `[lint] ${tool} is not installed; skipping ${tool} check.`;
  if (process.env.CI) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
  process.exit(0);
}

const result = spawnSync(tool, args, { stdio: 'inherit' });
process.exit(result.status ?? 1);
