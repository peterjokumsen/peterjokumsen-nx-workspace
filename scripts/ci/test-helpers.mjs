import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function runNodeCli(scriptPath, args, env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

export function cleanupTempDir(dir) {
  rmSync(dir, { recursive: true, force: true });
}

export function createGitRunner(repoRoot) {
  return (args) => {
    const result = spawnSync('git', ['-C', repoRoot, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: '/usr/local/bin:/usr/bin:/bin',
      },
    });
    if (result.status !== 0) {
      throw new Error(result.stderr || `git ${args.join(' ')} failed`);
    }
    return result.stdout.trim();
  };
}

export function createCaptureStream() {
  return {
    data: '',
    write(chunk) {
      this.data += String(chunk);
      return true;
    },
  };
}
