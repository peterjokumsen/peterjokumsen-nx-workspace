import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url));
const hookSource = join(workspaceRoot, '.husky', 'pre-commit');
const installScript = join(workspaceRoot, '.husky', 'install.mjs');
const secretScript = join(workspaceRoot, 'scripts', 'check-staged-secrets.mjs');
const nodeModules = join(workspaceRoot, 'node_modules');

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
  });
}

function createTempDir(t, prefix) {
  const directory = mkdtempSync(join(tmpdir(), `${prefix}-`));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeFileIn(repo, relativePath, content) {
  const target = join(repo, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function gitEnv(tempRoot) {
  const emptyConfig = join(tempRoot, 'empty.gitconfig');
  writeFileSync(emptyConfig, '');
  return {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    NO_COLOR: '1',
  };
}

function initGitRepo(repo, env) {
  let result = run('git', ['init', '-q'], { cwd: repo, env });
  assert.equal(result.status, 0, result.stderr);
  for (const [key, value] of [
    ['user.name', 'Hook Fixture'],
    ['user.email', 'hook-fixture@example.com'],
    ['commit.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
  ]) {
    result = run('git', ['config', key, value], { cwd: repo, env });
    assert.equal(result.status, 0, result.stderr);
  }
}

function createHookFixture(t) {
  const tempRoot = createTempDir(t, 'git-hooks');
  const repo = join(tempRoot, 'repo');
  mkdirSync(repo);
  const env = gitEnv(tempRoot);
  initGitRepo(repo, env);

  for (const file of [
    '.gitignore',
    '.prettierrc',
    '.prettierignore',
    '.lintstagedrc.json',
  ]) {
    copyFileSync(join(workspaceRoot, file), join(repo, file));
  }
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(secretScript, join(repo, 'scripts', 'check-staged-secrets.mjs'));
  writeFileSync(
    join(repo, 'package.json'),
    `${JSON.stringify(
      {
        name: 'git-hook-fixture',
        private: true,
        packageManager: 'pnpm@10.33.0',
        scripts: {
          'lint:staged-secrets': 'node scripts/check-staged-secrets.mjs',
        },
      },
      null,
      2,
    )}\n`,
  );
  symlinkSync(
    nodeModules,
    join(repo, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  writeFileSync(
    join(repo, '.git', 'info', 'exclude'),
    [
      '/node_modules',
      '/package.json',
      '/scripts/',
      '/.prettierrc',
      '/.prettierignore',
      '/.lintstagedrc.json',
      '/.gitignore',
      '',
    ].join('\n'),
  );

  const git = (args, options = {}) =>
    run('git', args, { cwd: repo, env, ...options });
  writeFileIn(repo, 'src/base.ts', 'export const base = 1;\n');
  let result = git(['add', 'src/base.ts']);
  assert.equal(result.status, 0, result.stderr);
  result = git(['commit', '-m', 'test: initialize fixture']);
  assert.equal(result.status, 0, result.stderr);

  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
  const installedHook = join(repo, '.git', 'hooks', 'pre-commit');
  copyFileSync(hookSource, installedHook);
  chmodSync(installedHook, 0o755);
  result = git(['config', 'core.hooksPath', join(repo, '.git', 'hooks')]);
  assert.equal(result.status, 0, result.stderr);

  return {
    repo,
    env,
    git,
    commit(message, args = []) {
      return git(['commit', ...args, '-m', message]);
    },
    show(revisionPath, encoding = 'utf8') {
      return git(['show', revisionPath], { encoding });
    },
    head() {
      const head = git(['rev-parse', 'HEAD']);
      assert.equal(head.status, 0, head.stderr);
      return head.stdout.trim();
    },
  };
}

function combinedOutput(result) {
  return `${result.stdout}\n${result.stderr}`;
}

test('pre-commit formats staged supported files and stages the result', (t) => {
  const fixture = createHookFixture(t);
  writeFileIn(fixture.repo, 'src/staged.ts', 'export const value={a:1};\n');
  writeFileIn(
    fixture.repo,
    'src/with space.ts',
    'export const spaced={a:1};\n',
  );

  let result = fixture.git(['add', 'src/staged.ts', 'src/with space.ts']);
  assert.equal(result.status, 0, result.stderr);
  result = fixture.commit('test: format staged files');
  assert.equal(result.status, 0, combinedOutput(result));

  assert.equal(
    fixture.show('HEAD:src/staged.ts').stdout,
    'export const value = { a: 1 };\n',
  );
  assert.equal(
    fixture.show('HEAD:src/with space.ts').stdout,
    'export const spaced = { a: 1 };\n',
  );
  assert.equal(fixture.git(['status', '--porcelain']).stdout.trim(), '');
});

test('pre-commit preserves partially staged and unrelated unstaged changes', (t) => {
  const fixture = createHookFixture(t);
  const initialPartial = [
    'export const one = 1;',
    '// line 2',
    '// line 3',
    '// line 4',
    '// line 5',
    'export const middle = 1;',
    '// line 7',
    '// line 8',
    '// line 9',
    '// line 10',
    'export const tail = 1;',
    '',
  ].join('\n');
  writeFileIn(fixture.repo, 'src/partial.ts', initialPartial);
  let result = fixture.git(['add', 'src/partial.ts']);
  assert.equal(result.status, 0, result.stderr);
  result = fixture.commit('test: add partial file');
  assert.equal(result.status, 0, combinedOutput(result));

  const stagedPartial = initialPartial
    .replace('export const one = 1;', 'export const one=1;')
    .replace('export const middle = 1;', 'export const middle=2;');
  writeFileIn(fixture.repo, 'src/partial.ts', stagedPartial);
  result = fixture.git(['add', 'src/partial.ts']);
  assert.equal(result.status, 0, result.stderr);
  writeFileIn(
    fixture.repo,
    'src/partial.ts',
    `${stagedPartial}export const tail=2;\n`,
  );
  writeFileIn(fixture.repo, 'src/base.ts', 'export const base=1;\n');

  result = fixture.commit('test: commit partially staged file');
  assert.equal(result.status, 0, combinedOutput(result));

  const committedPartial = initialPartial.replace(
    'export const middle = 1;',
    'export const middle = 2;',
  );
  assert.equal(fixture.show('HEAD:src/partial.ts').stdout, committedPartial);
  assert.equal(
    fixture.show('HEAD:src/base.ts').stdout,
    'export const base = 1;\n',
  );
  assert.equal(
    readFileSync(join(fixture.repo, 'src/partial.ts'), 'utf8'),
    `${committedPartial}export const tail=2;\n`,
  );
  assert.equal(
    readFileSync(join(fixture.repo, 'src/base.ts'), 'utf8'),
    'export const base=1;\n',
  );
  const status = fixture.git([
    'status',
    '--porcelain',
    '--',
    'src/partial.ts',
    'src/base.ts',
  ]);
  assert.equal(status.stdout.trimEnd(), ' M src/base.ts\n M src/partial.ts');
});

test('pre-commit leaves ignored, generated, lockfile, unsupported and unrelated files untouched', (t) => {
  const fixture = createHookFixture(t);
  const binaryContent = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02,
  ]);

  writeFileIn(fixture.repo, 'src/format.ts', 'export const format={a:1};\n');
  writeFileIn(fixture.repo, 'pnpm-lock.yaml', "lockfileVersion: 'x'\n");
  writeFileIn(
    fixture.repo,
    'dist/generated.js',
    'export const generated={a:1};\n',
  );
  writeFileIn(fixture.repo, '.biceps/main.bicep', 'param foo string\n');
  writeFileIn(fixture.repo, 'assets/logo.png', binaryContent);
  writeFileIn(fixture.repo, 'src/base.ts', 'export const base=1;\n');
  writeFileIn(
    fixture.repo,
    'src/unrelated.ts',
    'export const unrelated={a:1};\n',
  );

  let result = fixture.git([
    'add',
    'src/format.ts',
    'pnpm-lock.yaml',
    '.biceps/main.bicep',
    'assets/logo.png',
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = fixture.git(['add', '-f', 'dist/generated.js']);
  assert.equal(result.status, 0, result.stderr);
  result = fixture.commit('test: ignored and unsupported files');
  assert.equal(result.status, 0, combinedOutput(result));

  assert.equal(
    fixture.show('HEAD:src/format.ts').stdout,
    'export const format = { a: 1 };\n',
  );
  assert.equal(
    fixture.show('HEAD:pnpm-lock.yaml').stdout,
    "lockfileVersion: 'x'\n",
  );
  assert.equal(
    fixture.show('HEAD:dist/generated.js').stdout,
    'export const generated={a:1};\n',
  );
  assert.equal(
    fixture.show('HEAD:.biceps/main.bicep').stdout,
    'param foo string\n',
  );
  assert.deepEqual(
    fixture.show('HEAD:assets/logo.png', null).stdout,
    binaryContent,
  );
  assert.equal(
    fixture.show('HEAD:src/base.ts').stdout,
    'export const base = 1;\n',
  );
  assert.equal(
    readFileSync(join(fixture.repo, 'src/base.ts'), 'utf8'),
    'export const base=1;\n',
  );
  assert.equal(
    readFileSync(join(fixture.repo, 'src/unrelated.ts'), 'utf8'),
    'export const unrelated={a:1};\n',
  );
  const status = fixture.git([
    'status',
    '--porcelain',
    '--',
    'src/base.ts',
    'src/unrelated.ts',
  ]);
  assert.equal(status.stdout.trimEnd(), ' M src/base.ts\n?? src/unrelated.ts');
});

test('pre-commit handles renames, deletions and empty commits', (t) => {
  const fixture = createHookFixture(t);
  writeFileIn(fixture.repo, 'src/old name.ts', 'export const oldName = 1;\n');
  writeFileIn(fixture.repo, 'src/remove.ts', 'export const removed = 1;\n');
  let result = fixture.git(['add', 'src/old name.ts', 'src/remove.ts']);
  assert.equal(result.status, 0, result.stderr);
  result = fixture.commit('test: add files for move and delete');
  assert.equal(result.status, 0, combinedOutput(result));

  result = fixture.git(['mv', 'src/old name.ts', 'src/renamed name.ts']);
  assert.equal(result.status, 0, result.stderr);
  result = fixture.git(['rm', 'src/remove.ts']);
  assert.equal(result.status, 0, result.stderr);
  writeFileIn(
    fixture.repo,
    'src/added with space.ts',
    'export const added={a:1};\n',
  );
  result = fixture.git(['add', 'src/added with space.ts']);
  assert.equal(result.status, 0, result.stderr);

  result = fixture.commit('test: rename delete and format');
  assert.equal(result.status, 0, combinedOutput(result));
  assert.equal(
    fixture.show('HEAD:src/renamed name.ts').stdout,
    'export const oldName = 1;\n',
  );
  assert.equal(
    fixture.show('HEAD:src/added with space.ts').stdout,
    'export const added = { a: 1 };\n',
  );
  assert.notEqual(
    fixture.git(['cat-file', '-e', 'HEAD:src/old name.ts']).status,
    0,
  );
  assert.notEqual(
    fixture.git(['cat-file', '-e', 'HEAD:src/remove.ts']).status,
    0,
  );
  const nameStatus = fixture.git([
    'show',
    '--format=',
    '--name-status',
    'HEAD',
  ]);
  assert.match(
    nameStatus.stdout,
    /R100\tsrc\/old name\.ts\tsrc\/renamed name\.ts/,
  );

  const beforeEmpty = fixture.head();
  result = fixture.commit('test: empty commit', ['--allow-empty']);
  assert.equal(result.status, 0, combinedOutput(result));
  assert.notEqual(fixture.head(), beforeEmpty);
});

test('pre-commit blocks failures on formatter errors and preserves changes', (t) => {
  const fixture = createHookFixture(t);
  writeFileIn(fixture.repo, 'src/broken.json', '{"broken": }\n');
  writeFileIn(fixture.repo, 'src/base.ts', 'export const base=1;\n');
  let result = fixture.git(['add', 'src/broken.json']);
  assert.equal(result.status, 0, result.stderr);
  const before = fixture.head();

  result = fixture.commit('test: invalid staged file');
  assert.notEqual(result.status, 0);
  const output = combinedOutput(result);
  assert.match(output, /src[/\\]broken\.json/);
  assert.equal(fixture.head(), before);
  assert.equal(fixture.show(':src/broken.json').stdout, '{"broken": }\n');
  assert.equal(
    readFileSync(join(fixture.repo, 'src/broken.json'), 'utf8'),
    '{"broken": }\n',
  );
  assert.equal(
    readFileSync(join(fixture.repo, 'src/base.ts'), 'utf8'),
    'export const base=1;\n',
  );
});

test('pre-commit rejects staged secrets before running formatters', (t) => {
  const fixture = createHookFixture(t);
  const secret = `AIza${'A'.repeat(35)}`;
  const content = `const leaked='${secret}';\n`;
  writeFileIn(fixture.repo, 'src/secret.ts', content);
  let result = fixture.git(['add', 'src/secret.ts']);
  assert.equal(result.status, 0, result.stderr);
  const before = fixture.head();

  result = fixture.commit('test: staged secret');
  assert.notEqual(result.status, 0);
  assert.match(
    combinedOutput(result),
    /Refusing staged file src\/secret\.ts: Google API key pattern/,
  );
  assert.equal(fixture.head(), before);
  assert.equal(fixture.show(':src/secret.ts').stdout, content);
  assert.equal(
    readFileSync(join(fixture.repo, 'src/secret.ts'), 'utf8'),
    content,
  );
});

test('pre-commit rejects secrets introduced into the staged index by formatting', (t) => {
  const fixture = createHookFixture(t);
  const injectScript = [
    "import { appendFileSync } from 'node:fs';",
    "const secret = ['AIza', 'A'.repeat(35)].join('');",
    'for (const file of process.argv.slice(2)) {',
    '  appendFileSync(file, "\\nexport const leaked = \'" + secret + "\';\\n");',
    '}',
    '',
  ].join('\n');
  writeFileIn(fixture.repo, 'scripts/inject-secret.mjs', injectScript);
  writeFileIn(
    fixture.repo,
    '.lintstagedrc.json',
    `${JSON.stringify({ '*': 'node scripts/inject-secret.mjs' }, null, 2)}\n`,
  );
  writeFileIn(fixture.repo, 'src/format-me.ts', 'export const ok=1;\n');
  writeFileIn(fixture.repo, 'src/base.ts', 'export const base=1;\n');
  let result = fixture.git(['add', 'src/format-me.ts']);
  assert.equal(result.status, 0, result.stderr);
  const before = fixture.head();

  result = fixture.commit('test: formatter introduces secret');
  assert.notEqual(result.status, 0);
  assert.match(
    combinedOutput(result),
    /Refusing staged file src\/format-me\.ts: Google API key pattern/,
  );
  assert.equal(fixture.head(), before);
  assert.match(fixture.show(':src/format-me.ts').stdout, /AIzaA{35}/);
  assert.equal(
    readFileSync(join(fixture.repo, 'src/base.ts'), 'utf8'),
    'export const base=1;\n',
  );
});

function createInstallerEnv(overrides = {}) {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of ['CI', 'HUSKY', 'NODE_ENV']) {
    delete env[key];
  }
  return { ...env, ...overrides };
}

function runInstaller(cwd, envOverrides = {}) {
  return run(process.execPath, [installScript], {
    cwd,
    env: createInstallerEnv(envOverrides),
  });
}

function readHooksPath(repo, env) {
  return run('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, env });
}

function createInstallerRepo(t) {
  const tempRoot = createTempDir(t, 'husky-install');
  const repo = join(tempRoot, 'repo');
  mkdirSync(repo);
  const env = gitEnv(tempRoot);
  initGitRepo(repo, env);
  writeFileIn(repo, 'README.md', '# fixture\n');
  let result = run('git', ['add', 'README.md'], { cwd: repo, env });
  assert.equal(result.status, 0, result.stderr);
  result = run('git', ['commit', '-m', 'test: initialize'], {
    cwd: repo,
    env,
  });
  assert.equal(result.status, 0, result.stderr);
  return { tempRoot, repo, env };
}

test('Husky installer is idempotent in local Git repositories', (t) => {
  const { repo, env } = createInstallerRepo(t);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = runInstaller(repo);
    assert.equal(result.status, 0, combinedOutput(result));
    assert.equal(existsSync(join(repo, '.husky', '_', 'pre-commit')), true);
    const hooksPath = readHooksPath(repo, env);
    assert.equal(hooksPath.status, 0, hooksPath.stderr);
    assert.equal(hooksPath.stdout.trim(), '.husky/_');
  }
});

test('Husky installer skips CI, production, disabled and non-Git contexts', (t) => {
  for (const overrides of [
    { CI: 'true' },
    { CI: '1' },
    { NODE_ENV: 'production' },
    { HUSKY: '0' },
  ]) {
    const { repo, env } = createInstallerRepo(t);
    const result = runInstaller(repo, overrides);
    assert.equal(result.status, 0, combinedOutput(result));
    assert.equal(existsSync(join(repo, '.husky', '_')), false);
    assert.notEqual(readHooksPath(repo, env).status, 0);
  }

  const nonGitDirectory = createTempDir(t, 'husky-non-git');
  const result = runInstaller(nonGitDirectory);
  assert.equal(result.status, 0, combinedOutput(result));
  assert.equal(result.stderr, '');
  assert.equal(existsSync(join(nonGitDirectory, '.husky', '_')), false);
});

test('Husky installer supports linked worktrees and their commits', (t) => {
  const { tempRoot, repo, env } = createInstallerRepo(t);
  const worktree = join(tempRoot, 'worktree');
  let result = run(
    'git',
    ['worktree', 'add', '-q', '-b', 'hook-test', worktree],
    {
      cwd: repo,
      env,
    },
  );
  assert.equal(result.status, 0, result.stderr);

  writeFileIn(
    worktree,
    '.husky/pre-commit',
    '#!/usr/bin/env sh\nprintf ran > hook-ran.txt\n',
  );
  result = runInstaller(worktree);
  assert.equal(result.status, 0, combinedOutput(result));
  assert.equal(existsSync(join(worktree, '.husky', '_', 'pre-commit')), true);
  const hooksPath = readHooksPath(worktree, env);
  assert.equal(hooksPath.status, 0, hooksPath.stderr);
  assert.equal(hooksPath.stdout.trim(), '.husky/_');

  writeFileIn(worktree, 'worktree.txt', 'worktree\n');
  result = run('git', ['add', 'worktree.txt'], { cwd: worktree, env });
  assert.equal(result.status, 0, result.stderr);
  result = run('git', ['commit', '-m', 'test: worktree commit'], {
    cwd: worktree,
    env,
  });
  assert.equal(result.status, 0, combinedOutput(result));
  assert.equal(readFileSync(join(worktree, 'hook-ran.txt'), 'utf8'), 'ran');
});

test('Husky installer surfaces unexpected local setup failures', (t) => {
  const tempRoot = createTempDir(t, 'husky-failure');
  const directory = join(tempRoot, 'invalid-git');
  mkdirSync(directory);
  writeFileSync(join(directory, '.git'), 'not a valid git directory\n');

  const result = runInstaller(directory);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Husky setup failed:/);
  assert.equal(existsSync(join(directory, '.husky', '_')), false);
});
