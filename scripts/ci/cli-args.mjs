import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function parseFlags(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid or incomplete argument: ${flag ?? '(missing)'}`);
    }
    const key = flag
      .slice(2)
      .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
    options[key] = value;
  }
  return options;
}

export function parseModeArgs(argv) {
  const [mode, ...rest] = argv;
  return { mode, options: parseFlags(rest) };
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function runCliMain(moduleUrl, handler) {
  if (process.argv[1] !== fileURLToPath(moduleUrl)) {
    return;
  }
  Promise.resolve()
    .then(() => handler(process.argv.slice(2)))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
