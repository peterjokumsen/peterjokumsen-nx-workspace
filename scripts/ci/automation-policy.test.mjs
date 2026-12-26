import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));
const agents = readFileSync(join(workspaceRoot, 'AGENTS.md'), 'utf8');
const policy = readFileSync(
  join(workspaceRoot, 'docs', 'automation-first.md'),
  'utf8',
);

test('automation-first policy is mandatory and concrete', () => {
  assert.match(agents, /## Automation-First Engineering/);
  assert.match(agents, /Prefer existing Nx targets/);
  assert.match(agents, /Unavoidable exceptions require documented/);
  assert.match(policy, /Repeatable setup/);
  assert.match(policy, /human review and merge/i);
});
