import {
  DEFAULT_LOCAL_API_HOST,
  DEFAULT_LOCAL_API_PORT,
  formatStartupFailure,
  loadLocalStagingConfiguration,
  startLocalStagingServer,
  type StartedLocalStagingServer,
} from '../index';

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_LOCAL_API_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      'FAMILY_QUEST_LOCAL_API_PORT must be an integer between 1 and 65535.',
    );
  }
  return port;
}

async function run(argv: readonly string[]): Promise<void> {
  const checkOnly = argv.includes('--check');
  if (checkOnly) {
    loadLocalStagingConfiguration({ workspaceRoot: process.cwd() });
    process.stdout.write(
      'Family Quest staging local configuration is valid.\n',
    );
    return;
  }

  let started: StartedLocalStagingServer | undefined;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    const server = started;
    started = undefined;
    if (server === undefined) {
      return;
    }
    void server
      .close()
      .then(() => {
        process.exitCode = 0;
      })
      .catch(() => {
        process.exitCode = 1;
      });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  started = await startLocalStagingServer({
    workspaceRoot: process.cwd(),
    host: DEFAULT_LOCAL_API_HOST,
    port: parsePort(process.env['FAMILY_QUEST_LOCAL_API_PORT']),
  });
  process.stdout.write(
    `Family Quest staging API ready at ${started.url} (read-only, loopback-only).\n`,
  );
}

if (require.main === module) {
  void run(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(
      `Family Quest staging startup failed: ${formatStartupFailure(error)}\n`,
    );
    process.exitCode = 1;
  });
}

export { run as runLocalStagingCli };
