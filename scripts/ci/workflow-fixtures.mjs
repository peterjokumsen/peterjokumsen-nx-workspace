import assert from 'node:assert/strict';

export function jobBlock(workflow, name) {
  const marker = `\n  ${name}:\n`;
  const start = workflow.indexOf(marker);
  assert.notEqual(start, -1, `Missing workflow job: ${name}`);
  const rest = workflow.slice(start + marker.length);
  const next = rest.search(/\n {2}[a-zA-Z_]+:\n/);
  return next === -1 ? rest : rest.slice(0, next);
}
