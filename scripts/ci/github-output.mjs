import { appendFileSync, writeFileSync } from 'node:fs';

export function formatGithubOutput(values) {
  return `${Object.entries(values)
    .map(([key, value]) => `${key}=${String(value).replace(/\r?\n/g, ' ')}`)
    .join('\n')}\n`;
}

export function appendGithubOutput(path, values) {
  appendFileSync(path, formatGithubOutput(values));
}

export function coreOutputValues(result) {
  return {
    validated: result.validated,
    eligible: result.eligible,
    reason: result.reason,
    event: result.event ?? '',
    sha: result.sha ?? '',
    head_sha: result.headSha ?? '',
    artifact_sha: result.artifactSha ?? result.sha ?? '',
    base_sha: result.baseSha ?? '',
    run_id: result.runId ?? '',
    run_attempt: result.runAttempt ?? '',
    pr_number: result.prNumber ?? '',
  };
}

export function compatibilityMatrixValues(result) {
  return {
    matrix: JSON.stringify(result.matrix ?? []),
    matrix_shared: JSON.stringify(result.matrixShared ?? []),
    matrix_isolated: JSON.stringify(result.matrixIsolated ?? []),
    matrix_isolated_display: JSON.stringify(result.matrixIsolatedDisplay ?? []),
  };
}

export function writeResultOutput(options, result, githubValues) {
  const json = `${JSON.stringify(result)}\n`;
  if (options.output) {
    writeFileSync(options.output, json);
  }
  if (options.githubOutput) {
    appendGithubOutput(options.githubOutput, githubValues);
  }
  process.stdout.write(json);
}

export function parseGithubOutput(content) {
  return Object.fromEntries(
    String(content)
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  );
}
