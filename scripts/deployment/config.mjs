import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateCiManifest } from '../ci/affected-manifest.mjs';
import { parseModeArgs, runCliMain } from '../ci/cli-args.mjs';
import { assertAllowedKeys, isRecord } from '../ci/validation.mjs';

export const DEPLOYMENT_CONFIG_PATH = '.github/deployment/apps.json';
export const DEPLOYMENT_CONFIG_SCHEMA_VERSION = 1;
export { EXPECTED_REPOSITORY } from '../ci/affected-manifest.mjs';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertBoolean(value, label) {
  assert(typeof value === 'boolean', `${label} must be a boolean.`);
}

export function loadDeploymentConfig(workspaceRoot = process.cwd()) {
  const configPath = join(workspaceRoot, DEPLOYMENT_CONFIG_PATH);
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `Invalid deployment config ${DEPLOYMENT_CONFIG_PATH}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assertAllowedKeys(
    config,
    ['schemaVersion', 'infrastructure', 'applications'],
    'config',
  );
  assert(
    config.schemaVersion === DEPLOYMENT_CONFIG_SCHEMA_VERSION,
    `Unsupported deployment config schema: ${String(config.schemaVersion)}`,
  );
  assertAllowedKeys(
    config.infrastructure,
    ['template', 'location', 'commonParameters'],
    'config.infrastructure',
  );
  assert(
    typeof config.infrastructure.template === 'string' &&
      config.infrastructure.template.endsWith('.bicep'),
    'config.infrastructure.template must be a Bicep file.',
  );
  assert(
    typeof config.infrastructure.location === 'string' &&
      config.infrastructure.location.length > 0,
    'config.infrastructure.location is required.',
  );
  assert(
    isRecord(config.infrastructure.commonParameters),
    'config.infrastructure.commonParameters must be an object.',
  );
  assert(
    Array.isArray(config.applications),
    'config.applications must be an array.',
  );

  const names = new Set();
  for (const app of config.applications) {
    validateRegisteredApplication(app, names);
  }
  validateResourceIsolation(config);
  return config;
}

function validateRegisteredApplication(app, names) {
  validateApplicationKeysAndIdentity(app, names);
  validateApplicationBuild(app);
  validateApplicationArtifact(app);
  validateApplicationPreview(app);
  validateApplicationProduction(app);
  validateApplicationCleanup(app);
}

function validateResourceIsolation(config) {
  const swaNames = new Map();
  const resourceGroups = new Map();
  for (const app of config.applications) {
    const resource = getSwaResource(app, 'production');
    assert(
      !swaNames.has(resource.swaName) &&
        !resourceGroups.has(resource.resourceGroup),
      `Application '${app.name}' must not share an existing SWA resource or resource group with '${swaNames.get(resource.swaName) ?? resourceGroups.get(resource.resourceGroup)}'.`,
    );
    swaNames.set(resource.swaName, app.name);
    resourceGroups.set(resource.resourceGroup, app.name);
  }
}

export const ENVIRONMENT_OPERATIONS = [
  'preview',
  'staging',
  'cleanup',
  'production',
];

export const SWA_OPERATIONS = ['preview', 'cleanup', 'production'];

// jscpd:ignore-start
function validateApplicationKeysAndIdentity(app, names) {
  assertAllowedKeys(
    app,
    [
      'name',
      'project',
      'subDomain',
      'enabled',
      'credentials',
      'environment',
      'environments',
      'build',
      'artifact',
      'preview',
      'production',
      'cleanup',
    ],
    'application',
    [
      'name',
      'project',
      'subDomain',
      'enabled',
      'credentials',
      'environments',
      'build',
      'artifact',
      'preview',
      'production',
      'cleanup',
    ],
  );
  assert(
    typeof app.name === 'string' && /^[a-z0-9-]+$/.test(app.name),
    'application.name must be lowercase kebab-case.',
  );
  assert(
    !names.has(app.name),
    `Duplicate application registration: ${app.name}`,
  );
  names.add(app.name);
  assert(
    typeof app.project === 'string' && app.project.length > 0,
    `application ${app.name} requires project.`,
  );
  assert(
    typeof app.subDomain === 'string' && app.subDomain.length > 0,
    `application ${app.name} requires subDomain.`,
  );
  assertBoolean(app.enabled, `${app.name}.enabled`);
  assert(
    app.credentials === 'shared' || app.credentials === 'isolated',
    `${app.name}.credentials must be shared or isolated.`,
  );
  if (Object.hasOwn(app, 'environment')) {
    assertAllowedKeys(
      app.environment,
      ['preview', 'production'],
      `${app.name}.environment`,
      [],
    );
    assert(
      typeof app.environment.production === 'string' &&
        app.environment.production.length > 0,
      `${app.name}.environment.production is required.`,
    );
  }
  validateApplicationEnvironments(app);
}

function validateApplicationEnvironments(app) {
  assert(
    isRecord(app.environments),
    `${app.name}.environments must be an object of allowlisted GitHub Environment names.`,
  );
  assertAllowedKeys(
    app.environments,
    ENVIRONMENT_OPERATIONS,
    `${app.name}.environments`,
    [],
  );
  for (const [operation, name] of Object.entries(app.environments)) {
    assert(
      typeof name === 'string' && name === `${app.name}-${operation}`,
      `${app.name}.environments.${operation} must be the exact allowlisted '${app.name}-${operation}'.`,
    );
  }
  const required = [
    ['preview', app.preview?.enabled === true],
    ['cleanup', app.cleanup?.enabled === true],
    ['production', app.production?.enabled === true],
    ['staging', app.staging?.enabled === true],
  ];
  for (const [operation, enabled] of required) {
    if (enabled) {
      assert(
        typeof app.environments[operation] === 'string' &&
          app.environments[operation].length > 0,
        `${app.name}.environments.${operation} is required for enabled ${operation}.`,
      );
    }
  }
  if (Object.hasOwn(app, 'environment')) {
    assert(
      app.environments.production === app.environment.production,
      `${app.name}.environments.production must match the protected environment ${app.environment.production}.`,
    );
  }
}

export function getEnvironmentName(app, operation) {
  assert(
    ENVIRONMENT_OPERATIONS.includes(operation),
    `Unsupported environment operation: ${String(operation)}`,
  );
  const name = app.environments?.[operation];
  assert(
    typeof name === 'string' && name === `${app.name}-${operation}`,
    `Missing or unauthorized GitHub Environment mapping for '${app.name}:${operation}'.`,
  );
  return name;
}

export function getAllowlistedEnvironments(config) {
  const names = new Set();
  for (const app of config.applications) {
    for (const operation of ENVIRONMENT_OPERATIONS) {
      if (Object.hasOwn(app.environments ?? {}, operation)) {
        names.add(getEnvironmentName(app, operation));
      }
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

function isOperationConfigured(app, operation) {
  if (operation === 'preview') {
    return app.preview?.enabled === true;
  }
  if (operation === 'cleanup') {
    return app.cleanup?.enabled === true;
  }
  if (operation === 'production') {
    return app.production?.enabled === true;
  }
  return operation === 'staging' && app.staging?.enabled === true;
}

export function getEnvironmentRequirements(config) {
  const requirements = [];
  for (const app of config.applications) {
    for (const operation of ENVIRONMENT_OPERATIONS) {
      if (!isOperationConfigured(app, operation)) {
        continue;
      }
      requirements.push({
        name: getEnvironmentName(app, operation),
        app: app.name,
        operation,
        protection: getRequiredProtection(app, operation),
      });
    }
  }
  return requirements.sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}

function getRequiredProtection(app, operation) {
  if (operation === 'cleanup') {
    return 'automatic';
  }
  if (operation === 'production' && Object.hasOwn(app, 'environment')) {
    return 'protected';
  }
  return 'configurable';
}

export function getRequiredEnvironments(config) {
  return [
    ...new Set(getEnvironmentRequirements(config).map(({ name }) => name)),
  ].sort((left, right) => left.localeCompare(right));
}

function validateApplicationBuild(app) {
  assertAllowedKeys(app.build, ['pull_request', 'push'], `${app.name}.build`);
  for (const event of ['pull_request', 'push']) {
    assert(
      typeof app.build[event] === 'string' && app.build[event].length > 0,
      `${app.name}.build.${event} is required.`,
    );
  }
}

function validateApplicationArtifact(app) {
  assertAllowedKeys(
    app.artifact,
    ['staticPath', 'policy', 'packager'],
    `${app.name}.artifact`,
    ['staticPath', 'policy'],
  );
  assert(
    typeof app.artifact.staticPath === 'string' &&
      app.artifact.staticPath.endsWith('/browser'),
    `${app.name}.artifact.staticPath must be a browser output directory.`,
  );
  assert(
    app.artifact.policy === 'default' || app.artifact.policy === 'family-quest',
    `${app.name}.artifact.policy is unsupported.`,
  );
  if (Object.hasOwn(app.artifact, 'packager')) {
    assert(
      typeof app.artifact.packager === 'string' &&
        app.artifact.packager.endsWith('.mjs'),
      `${app.name}.artifact.packager must be a script path.`,
    );
  }
}

function validateApplicationPreview(app) {
  assertAllowedKeys(
    app.preview,
    ['enabled', 'environment', 'reason'],
    `${app.name}.preview`,
    ['enabled'],
  );
  assertBoolean(app.preview.enabled, `${app.name}.preview.enabled`);
}

function validateApplicationProduction(app) {
  assertAllowedKeys(
    app.production,
    [
      'enabled',
      'environment',
      'authorizationVariable',
      'requiresResourceReadiness',
      'provision',
      'resourceName',
      'resourceGroup',
      'stagingEnvironmentPolicy',
    ],
    `${app.name}.production`,
    ['enabled', 'environment', 'provision', 'resourceName', 'resourceGroup'],
  );
  assertBoolean(app.production.enabled, `${app.name}.production.enabled`);
  assert(
    app.production.environment === 'production',
    `${app.name}.production.environment must be 'production'.`,
  );
  if (Object.hasOwn(app.production, 'authorizationVariable')) {
    assert(
      typeof app.production.authorizationVariable === 'string' &&
        /^[A-Z][A-Z0-9_]*$/.test(app.production.authorizationVariable),
      `${app.name}.production.authorizationVariable must be an uppercase variable name.`,
    );
  }
  if (Object.hasOwn(app.production, 'requiresResourceReadiness')) {
    assertBoolean(
      app.production.requiresResourceReadiness,
      `${app.name}.production.requiresResourceReadiness`,
    );
  }
  for (const key of ['resourceName', 'resourceGroup']) {
    assert(
      typeof app.production[key] === 'string' &&
        /^[a-z0-9-]+$/.test(app.production[key]),
      `${app.name}.production.${key} must be lowercase kebab-case.`,
    );
  }
  assert(
    app.production.resourceName === `${app.name}-static-web-app` &&
      app.production.resourceGroup === `${app.name}-swa-rg`,
    `${app.name}.production must map to its existing SWA resource '${app.name}-static-web-app' / '${app.name}-swa-rg'.`,
  );
  if (Object.hasOwn(app.production, 'stagingEnvironmentPolicy')) {
    assert(
      app.production.stagingEnvironmentPolicy === 'Enabled' ||
        app.production.stagingEnvironmentPolicy === 'Disabled',
      `${app.name}.production.stagingEnvironmentPolicy must be Enabled or Disabled.`,
    );
  }
  assertAllowedKeys(
    app.production.provision,
    ['enabled', 'parameters'],
    `${app.name}.production.provision`,
    ['enabled'],
  );
  assertBoolean(
    app.production.provision.enabled,
    `${app.name}.production.provision.enabled`,
  );
  if (Object.hasOwn(app.production.provision, 'parameters')) {
    assert(
      isRecord(app.production.provision.parameters),
      `${app.name}.production.provision.parameters must be an object.`,
    );
    for (const [key, value] of Object.entries(
      app.production.provision.parameters,
    )) {
      assert(
        /^[A-Za-z][A-Za-z0-9]*$/.test(key) &&
          typeof value === 'string' &&
          value.length > 0,
        `${app.name}.production.provision.parameters.${key} is invalid.`,
      );
    }
  }
}

function validateApplicationCleanup(app) {
  assertAllowedKeys(app.cleanup, ['enabled'], `${app.name}.cleanup`);
  assertBoolean(app.cleanup.enabled, `${app.name}.cleanup.enabled`);
}
// jscpd:ignore-end

export function getApplication(config, name) {
  const app = config.applications.find((entry) => entry.name === name);
  assert(app, `Application '${name}' is not registered for deployment.`);
  return app;
}

export function getBuildConfiguration(app, event) {
  assert(event === 'pull_request' || event === 'push', 'Unsupported event.');
  return app.build[event];
}

export function getProvisioningPlan(
  config,
  app,
  event,
  { infrastructureChanged = false, resourceExists } = {},
) {
  if (event !== 'push' || !app.production.provision.enabled) {
    return {
      run: false,
      requiresSeparateAuthorization: false,
      reason: 'Provisioning only runs for enabled production applications.',
    };
  }
  if (resourceExists === false) {
    return {
      run: true,
      requiresSeparateAuthorization: true,
      reason:
        'Required Azure resource is missing; separately authorized provisioning required.',
    };
  }
  if (resourceExists !== true) {
    return {
      run: true,
      requiresSeparateAuthorization: true,
      reason:
        'Azure resource existence was not verified; verify the existing resource before treating this as an app-only deployment.',
    };
  }
  if (infrastructureChanged) {
    return {
      run: true,
      requiresSeparateAuthorization: true,
      reason:
        'Infrastructure files changed; separately authorized provisioning required before app-only deployment.',
    };
  }
  return {
    run: false,
    requiresSeparateAuthorization: false,
    reason:
      'Infrastructure unchanged and required resource verified; app-only deployment requires no subscription provisioning.',
  };
}

export function canonicalPullRequestNumber(prNumber) {
  if (typeof prNumber === 'number') {
    if (Number.isSafeInteger(prNumber) && prNumber > 0) {
      return prNumber;
    }
  } else if (
    typeof prNumber === 'string' &&
    /^[1-9]\d*$/.test(prNumber) &&
    Number.isSafeInteger(Number(prNumber))
  ) {
    return Number(prNumber);
  }
  throw new Error('A positive pull request number is required for cleanup.');
}

export function getSwaResource(app, operation = 'production') {
  assert(
    SWA_OPERATIONS.includes(operation),
    `Unsupported SWA resource operation: '${String(operation)}'.`,
  );
  assert(
    typeof app?.production?.resourceName === 'string' &&
      app.production.resourceName.length > 0 &&
      typeof app.production.resourceGroup === 'string' &&
      app.production.resourceGroup.length > 0,
    `Missing SWA resource mapping for '${app?.name ?? 'unknown'}'.`,
  );
  assert(
    app.production.resourceName === `${app.name}-static-web-app` &&
      app.production.resourceGroup === `${app.name}-swa-rg`,
    `SWA resource mapping for '${app.name}' must target its existing SWA resource '${app.name}-static-web-app' / '${app.name}-swa-rg'.`,
  );
  return {
    swaName: app.production.resourceName,
    resourceGroup: app.production.resourceGroup,
  };
}

export function getSwaOperationTarget(app, operation, { prNumber } = {}) {
  const resource = getSwaResource(app, operation);
  if (operation === 'production') {
    assert(
      app.production.environment === 'production',
      `Production target for '${app.name}' must be the production environment.`,
    );
    return { ...resource, deployEnvironment: 'production' };
  }
  const number = canonicalPullRequestNumber(prNumber);
  return { ...resource, deployEnvironment: String(number) };
}

export function buildBicepParameters(config, app, sha) {
  return {
    template: config.infrastructure.template,
    deploymentName: `${app.name}.main.${String(sha).slice(0, 7)}`,
    ...getSwaResource(app),
    parameters: {
      ...config.infrastructure.commonParameters,
      appName: app.name,
      subDomain: app.subDomain,
      ...(app.production.stagingEnvironmentPolicy
        ? { stagingEnvironmentPolicy: app.production.stagingEnvironmentPolicy }
        : {}),
      ...(app.production.provision.parameters
        ? app.production.provision.parameters
        : undefined),
    },
  };
}

export function createArtifactBuildPlan({ config, manifest }) {
  validateCiManifest(manifest);
  const plan = [];
  for (const name of manifest.deployableProjects) {
    const app = getApplication(config, name);
    if (!app.enabled) {
      continue;
    }
    plan.push({
      app: app.name,
      project: app.project,
      event: manifest.source.event,
      buildConfiguration: getBuildConfiguration(app, manifest.source.event),
      artifactPolicy: app.artifact.policy,
      packager: app.artifact.packager ?? null,
      staticPath: app.artifact.staticPath,
    });
  }
  return plan;
}

export function createDeploymentIntents({
  config,
  manifest,
  authorization = {},
  pr = null,
}) {
  validateCiManifest(manifest);
  const { event } = manifest.source;
  assertTrustedDeploymentContext(manifest, event, pr);

  const intents = [];
  for (const name of manifest.deployableProjects) {
    const intent = createDeploymentIntent({
      config,
      app: getApplication(config, name),
      event,
      manifest,
      authorization,
    });
    if (intent) {
      intents.push(intent);
    }
  }
  return intents;
}

function assertTrustedDeploymentContext(manifest, event, pr) {
  if (event === 'push') {
    assert(
      manifest.source.ref === 'refs/heads/main',
      'Push manifest must target main.',
    );
    assert(
      manifest.source.branch === 'main',
      'Push manifest branch must be main.',
    );
    assert(
      manifest.source.sha === manifest.source.headSha,
      'Push manifest commit must equal head SHA.',
    );
    return;
  }
  assert(pr !== null, 'Pull request deployment requires trusted PR state.');
  if (!pr) {
    throw new Error('Pull request deployment requires trusted PR state.');
  }
  assert(pr.state === 'OPEN', 'Pull request is not open; deployment refused.');
  assert(pr.baseRef === 'main', 'Pull request must target main.');
  assert(
    Number(pr.number) === manifest.source.pr.number,
    'Pull request number does not match manifest.',
  );
  assert(
    pr.headSha === manifest.source.headSha,
    'Pull request head SHA is stale relative to manifest.',
  );
}

function createDeploymentIntent({
  config,
  app,
  event,
  manifest,
  authorization,
}) {
  if (!app.enabled) {
    return null;
  }
  const isPullRequest = event === 'pull_request';
  if (isPullRequest && !app.preview.enabled) {
    return null;
  }
  if (!isPullRequest && !app.production.enabled) {
    return null;
  }
  if (!isPullRequest && app.production.authorizationVariable) {
    if (authorization[app.production.authorizationVariable] !== 'true') {
      return null;
    }
  }
  const operation = isPullRequest ? 'preview' : 'production';
  const target = getSwaOperationTarget(app, operation, {
    prNumber: isPullRequest ? manifest.source.pr.number : undefined,
  });
  const environmentName = getEnvironmentName(app, operation);
  const provision = getProvisioningPlan(config, app, event, {
    infrastructureChanged: manifest.infrastructureChanged,
    resourceExists: authorization[`resourceExists:${app.name}`],
  });
  return {
    app: app.name,
    project: app.project,
    subDomain: app.subDomain,
    event,
    prNumber: isPullRequest ? manifest.source.pr.number : null,
    buildConfiguration: getBuildConfiguration(app, event),
    artifactPolicy: app.artifact.policy,
    packager: app.artifact.packager ?? null,
    previewEnabled: app.preview.enabled,
    deployEnvironment: target.deployEnvironment,
    environmentName,
    credentialProfile: app.credentials,
    requiresResourceReadiness:
      app.production.requiresResourceReadiness === true,
    infraChanged: manifest.infrastructureChanged,
    provision,
    resource: {
      swaName: target.swaName,
      resourceGroup: target.resourceGroup,
    },
    bicep: buildBicepParameters(config, app, manifest.source.sha),
    cleanupEnabled: app.cleanup.enabled,
  };
}

export function createCleanupIntents({ config }) {
  return config.applications
    .filter((app) => app.enabled && app.cleanup.enabled)
    .map((app) => ({
      app: app.name,
      ...getSwaResource(app, 'cleanup'),
      credentials: app.credentials,
    }));
}

function runCli(argv) {
  const { mode, options } = parseModeArgs(argv);
  const config = loadDeploymentConfig(options.workspaceRoot ?? process.cwd());
  let result;
  switch (mode) {
    case 'build-plan': {
      result = createArtifactBuildPlan({
        config,
        manifest: JSON.parse(readFileSync(options.manifest, 'utf8')),
      });
      break;
    }
    case 'deployment-intents': {
      result = createDeploymentIntents({
        config,
        manifest: JSON.parse(readFileSync(options.manifest, 'utf8')),
        authorization: JSON.parse(options.authorization ?? '{}'),
        pr: options.pr ? JSON.parse(options.pr) : null,
      });
      break;
    }
    case 'cleanup-intents': {
      result = createCleanupIntents({ config });
      break;
    }
    case 'provisioning-plan': {
      const app = getApplication(config, options.app);
      const operation =
        options.event === 'pull_request' ? 'preview' : 'production';
      const target = getSwaOperationTarget(app, operation, {
        prNumber: options.pr,
      });
      result = {
        app: app.name,
        ...getProvisioningPlan(config, app, options.event, {
          infrastructureChanged: options.infrastructureChanged === 'true',
          resourceExists:
            options.resourceExists === undefined
              ? undefined
              : options.resourceExists === 'true',
        }),
        ...buildBicepParameters(config, app, options.sha ?? '0000000'),
        swaName: target.swaName,
        resourceGroup: target.resourceGroup,
        deployEnvironment: target.deployEnvironment,
      };
      break;
    }
    default:
      throw new Error(`Unknown mode: ${mode ?? '(missing)'}`);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

runCliMain(import.meta.url, runCli);
