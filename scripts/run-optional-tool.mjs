#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const [tool, ...args] = process.argv.slice(2);

if (!tool) {
  console.error('Usage: run-optional-tool.mjs <tool> [args...]');
  process.exit(1);
}

const localTool = join(process.cwd(), 'node_modules', '.bin', tool);
const toolPath = existsSync(localTool) ? localTool : tool;
const finder = process.platform === 'win32' ? 'where' : 'which';
const found =
  toolPath !== tool ||
  spawnSync(finder, [tool], { stdio: 'ignore' }).status === 0;

if (!found) {
  const message = `[lint] ${tool} is not installed; skipping ${tool} check.`;
  if (process.env.CI) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
  process.exit(0);
}

const result = spawnSync(toolPath, args, { stdio: 'inherit' });
process.exit(result.status ?? 1);
