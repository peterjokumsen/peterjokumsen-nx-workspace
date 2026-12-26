import { execFileSync } from 'node:child_process';

const patterns = [
  /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /"private_key"\s*:\s*"-----BEGIN/,
  /service-account.*\.json/i,
];

let staged = '';
try {
  staged = execFileSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' });
} catch {
  process.exit(0);
}

const files = staged.split('\n').filter(Boolean);
let failed = false;
for (const file of files) {
  if (patterns.some((p) => p.test(file))) {
    console.error(`Blocked staged file (potential secret): ${file}`);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log('Secret scan: OK');
