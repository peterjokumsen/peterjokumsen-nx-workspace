#!/usr/bin/env node
import { runCliMain } from '../ci/cli-args.mjs';

export const REQUIRED_AZURE_CREDENTIAL_VARIABLES = [
  'AZURE_CLIENT_ID',
  'AZURE_TENANT_ID',
  'AZURE_SUBSCRIPTION_ID',
];

export function verifyAzureCredentials(environment = process.env) {
  const missing = REQUIRED_AZURE_CREDENTIAL_VARIABLES.filter(
    (name) =>
      typeof environment[name] !== 'string' ||
      environment[name].trim().length === 0,
  );
  if (missing.length > 0) {
    return {
      valid: false,
      missing,
      reason: `Missing environment-scoped Azure credential${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`,
    };
  }
  return { valid: true, missing: [], reason: null };
}

function runCli() {
  const result = verifyAzureCredentials(process.env);
  if (!result.valid) {
    console.error(`::error::${result.reason}`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Environment-scoped Azure credentials are present.\n');
}

runCliMain(import.meta.url, runCli);
