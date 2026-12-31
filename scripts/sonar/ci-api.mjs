import { redactSecrets } from './ci-contract.mjs';

export class SonarApiError extends Error {
  constructor(
    message,
    { authentication = false, retryable = false, code = '' } = {},
  ) {
    super(message);
    this.name = 'SonarApiError';
    this.authentication = authentication;
    this.retryable = retryable;
    this.code = code;
  }
}

const defaultSleep = (delayMs) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));

const SupportedOrigin = 'https://sonarcloud.io';

function trimTrailingSlashes(value) {
  let trimmed = String(value);
  while (trimmed.endsWith('/')) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
}

function sonarErrorMessage(body, status) {
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed?.errors)) {
      const messages = parsed.errors
        .map((item) => String(item?.msg ?? '').trim())
        .filter(Boolean);
      if (messages.length > 0) {
        return `HTTP ${status}: ${messages.join('; ')}`;
      }
    }
  } catch {
    // Fall through to the generic status message.
  }
  return `HTTP ${status}`;
}

function validatePaging(path, page, expectedTotal, paging) {
  if (
    !paging ||
    paging.pageIndex !== page ||
    !Number.isInteger(paging.pageSize) ||
    paging.pageSize <= 0 ||
    paging.pageSize > 500 ||
    !Number.isInteger(paging.total) ||
    paging.total < 0
  ) {
    throw new SonarApiError(
      `Sonar API ${path} returned invalid paging metadata for page ${page}`,
    );
  }
  if (expectedTotal !== null && paging.total !== expectedTotal) {
    throw new SonarApiError(
      `Sonar API ${path} changed total count between pages`,
    );
  }
}

export class SonarApiClient {
  constructor({
    baseUrl = SupportedOrigin,
    organization,
    projectKey,
    token = '',
    fetchImpl = globalThis.fetch,
    maxAttempts = 3,
    baseDelayMs = 150,
    maxDelayMs = 2000,
    requestTimeoutMs = 15000,
    sleep = defaultSleep,
    maxPages = 20,
    pageSize = 100,
  }) {
    let parsed;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new Error('Sonar API base URL is invalid');
    }
    if (
      parsed.protocol !== 'https:' ||
      `${parsed.protocol}//${parsed.host}` !== SupportedOrigin
    ) {
      throw new Error(
        `Sonar API base URL must be ${SupportedOrigin} over HTTPS`,
      );
    }
    this.baseUrl = trimTrailingSlashes(parsed.toString());
    this.organization = organization;
    this.projectKey = projectKey;
    this.token = String(token ?? '').trim();
    this.fetchImpl = fetchImpl;
    this.maxAttempts = Math.min(Math.max(Number(maxAttempts) || 3, 1), 5);
    this.baseDelayMs = Math.max(Number(baseDelayMs) || 150, 0);
    this.maxDelayMs = Math.max(Number(maxDelayMs) || 2000, 0);
    this.requestTimeoutMs = Math.max(Number(requestTimeoutMs) || 15000, 1);
    this.sleep = sleep;
    this.maxPages = Math.max(Number(maxPages) || 20, 1);
    this.pageSize = Math.min(Math.max(Number(pageSize) || 100, 1), 500);
  }

  retryDelay(attempt) {
    let delay = this.baseDelayMs;
    for (let step = 1; step < attempt; step += 1) {
      delay *= 2;
      if (delay >= this.maxDelayMs) {
        return this.maxDelayMs;
      }
    }
    return Math.min(delay, this.maxDelayMs);
  }

  buildRequestUrl(path, query) {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
    return url;
  }

  responseError(path, body, status) {
    const message = redactSecrets(sonarErrorMessage(body, status), this.token);
    if (status === 401 || status === 403) {
      return new SonarApiError(`Sonar API ${path}: ${message}`, {
        authentication: true,
      });
    }
    return new SonarApiError(`Sonar API ${path}: ${message}`, {
      retryable: status === 429 || status >= 500,
    });
  }

  normalizeRequestError(error) {
    if (error instanceof SonarApiError) {
      return new SonarApiError(redactSecrets(error.message, this.token), {
        authentication: error.authentication,
        retryable: error.retryable,
        code: error.code,
      });
    }
    return new SonarApiError(
      `Sonar API request failed: ${redactSecrets(error?.message ?? error, this.token)}`,
      { retryable: true },
    );
  }

  async requestJson(url, path, signal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new SonarApiError(
          `Sonar API ${path}: HTTP ${response.status} redirect rejected to protect credentials`,
          { code: 'redirect-rejected' },
        );
      }
      const body = await response.text();
      if (!response.ok) {
        throw this.responseError(path, body, response.status);
      }
      try {
        return JSON.parse(body);
      } catch (error) {
        throw new SonarApiError(
          `Sonar API ${path} returned invalid JSON: ${redactSecrets(error.message, this.token)}`,
        );
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async getJson(path, query, { signal } = {}) {
    if (signal?.aborted) {
      throw new SonarApiError('Sonar API request aborted', {
        retryable: true,
      });
    }
    const url = this.buildRequestUrl(path, query);
    let lastError = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        return await this.requestJson(url, path, signal);
      } catch (error) {
        const normalized = this.normalizeRequestError(error);
        if (!normalized.retryable) {
          throw normalized;
        }
        lastError = normalized;
      }
      if (attempt < this.maxAttempts) {
        await this.sleep(this.retryDelay(attempt));
      }
    }
    throw lastError ?? new SonarApiError('Sonar API request failed');
  }

  async paginate(path, baseQuery, fetchPage) {
    let expectedTotal = null;
    let accumulated = 0;
    const all = [];
    for (let page = 1; page <= this.maxPages; page += 1) {
      const query = {
        ...baseQuery,
        ps: this.pageSize,
        p: page,
      };
      const result = await fetchPage(query);
      validatePaging(path, page, expectedTotal, result.paging);
      if (expectedTotal === null) {
        expectedTotal = result.paging.total;
        if (expectedTotal > this.maxPages * this.pageSize) {
          throw new SonarApiError(
            `Sonar API ${path} requires more than ${this.maxPages} pages`,
          );
        }
      }
      accumulated += result.items.length;
      if (accumulated > expectedTotal) {
        throw new SonarApiError(
          `Sonar API ${path} returned more items than total ${expectedTotal}`,
        );
      }
      all.push(...result.items);
      if (accumulated === expectedTotal) {
        return all;
      }
      if (result.items.length === 0) {
        throw new SonarApiError(
          `Sonar API ${path} returned an empty page before total ${expectedTotal}`,
        );
      }
    }
    throw new SonarApiError(
      `Sonar API ${path} exceeded ${this.maxPages} pages`,
    );
  }

  async checkOrganization(organization = this.organization) {
    const document = await this.getJson('/api/navigation/organization', {
      organization,
    });
    const key = document?.organization?.key;
    if (key && key !== organization) {
      throw new SonarApiError(
        `Sonar organization response ${JSON.stringify(key)} does not match ${JSON.stringify(organization)}`,
      );
    }
    const subscription = String(
      document?.organization?.subscription ?? '',
    ).trim();
    if (!subscription) {
      throw new SonarApiError(
        'Sonar organization response is missing subscription capability',
      );
    }
    const visibility = String(
      document?.organization?.projectVisibility ?? '',
    ).trim();
    return { subscription, visibility };
  }

  async checkProject(
    organization = this.organization,
    projectKey = this.projectKey,
  ) {
    const document = await this.getJson('/api/components/show', {
      component: projectKey,
      organization,
    });
    const component = document?.component;
    if (!component?.key) {
      throw new SonarApiError(
        'Sonar project response is missing component identity',
      );
    }
    return {
      key: component.key,
      organization: component.organization ?? '',
      qualifier: component.qualifier ?? '',
      visibility: String(component.visibility ?? '').trim(),
    };
  }

  async checkAnalysisMode(
    organization = this.organization,
    projectKey = this.projectKey,
  ) {
    const document = await this.getJson('/api/settings/values', {
      component: projectKey,
      organization,
      keys: 'sonar.autoscan.enabled',
    });
    const settings = Array.isArray(document?.settings)
      ? document.settings
      : null;
    if (!settings) {
      throw new SonarApiError(
        'Sonar analysis mode response is missing settings',
      );
    }
    const matches = settings.filter(
      (setting) => setting?.key === 'sonar.autoscan.enabled',
    );
    if (matches.length === 0) {
      return { mode: 'unknown', settingPresent: false };
    }
    if (matches.length > 1) {
      throw new SonarApiError(
        'Sonar analysis mode response contains duplicate settings',
      );
    }
    const raw = matches[0]?.value;
    if (raw === true || String(raw).toLowerCase() === 'true') {
      return { mode: 'automatic', settingPresent: true };
    }
    if (raw === false || String(raw).toLowerCase() === 'false') {
      return { mode: 'ci-based', settingPresent: true };
    }
    return { mode: 'unknown', settingPresent: true };
  }

  async getTask(taskId, { additionalFields = 'scannerContext' } = {}) {
    const document = await this.getJson('/api/ce/task', {
      id: taskId,
      ...(additionalFields ? { additionalFields } : {}),
    });
    const task = document?.task;
    if (!task?.id && !task?.status) {
      throw new SonarApiError('Sonar Compute Engine task response is empty');
    }
    return {
      id: String(task.id ?? ''),
      status: String(task.status ?? ''),
      analysisId: String(task.analysisId ?? ''),
      componentKey: String(task.componentKey ?? ''),
      type: String(task.type ?? ''),
      errorMessage: String(task.errorMessage ?? ''),
      pullRequest: String(task.pullRequest ?? ''),
      branch: String(task.branch ?? ''),
      branchType: String(task.branchType ?? ''),
      scannerContext: String(task.scannerContext ?? ''),
    };
  }

  async searchAnalyses({
    organization = this.organization,
    projectKey = this.projectKey,
    branch,
    pullRequest,
  } = {}) {
    if (pullRequest !== undefined && pullRequest !== null) {
      throw new SonarApiError(
        'Sonar branch analysis API does not support pullRequest queries',
        { code: 'unsupported-pr-analysis-query' },
      );
    }
    if (!branch) {
      throw new SonarApiError('Sonar branch analysis query requires branch');
    }
    return this.paginate(
      '/api/project_analyses/search',
      {
        project: projectKey,
        organization,
        branch,
      },
      async (query) => {
        const document = await this.getJson(
          '/api/project_analyses/search',
          query,
        );
        return {
          items: (Array.isArray(document?.analyses)
            ? document.analyses
            : []
          ).map((analysis) => ({
            key: String(analysis?.key ?? '').trim(),
            revision: String(analysis?.revision ?? '').trim(),
          })),
          paging: document?.paging,
        };
      },
    );
  }

  async getLatestBranchAnalysis(
    branch,
    organization = this.organization,
    projectKey = this.projectKey,
  ) {
    const document = await this.getJson('/api/project_analyses/search', {
      project: projectKey,
      organization,
      branch,
      ps: 1,
      p: 1,
    });
    if (
      !document?.paging ||
      !Array.isArray(document?.analyses) ||
      document.paging.pageIndex !== 1 ||
      !Number.isInteger(document.paging.total) ||
      document.paging.total < 0 ||
      document.analyses.length > document.paging.total
    ) {
      throw new SonarApiError(
        'Sonar project analyses response has invalid paging metadata',
      );
    }
    const analysis = document.analyses[0];
    if (!analysis) {
      return null;
    }
    return {
      key: String(analysis?.key ?? '').trim(),
      revision: String(analysis?.revision ?? '').trim(),
    };
  }

  async getPullRequest({
    organization = this.organization,
    projectKey = this.projectKey,
    prNumber,
  } = {}) {
    const document = await this.getJson('/api/project_pull_requests/list', {
      project: projectKey,
      organization,
    });
    if (!Array.isArray(document?.pullRequests)) {
      throw new SonarApiError(
        'Sonar pull request response has a malformed pullRequests list',
      );
    }
    let matched = null;
    for (const pullRequest of document.pullRequests) {
      const key = String(pullRequest?.key ?? '').trim();
      if (!key) {
        throw new SonarApiError(
          'Sonar pull request response contains an entry without a key',
        );
      }
      if (key === String(prNumber)) {
        if (matched) {
          throw new SonarApiError(
            `Sonar pull request response contains duplicate PR ${key}`,
          );
        }
        matched = pullRequest;
      }
    }
    if (!matched) {
      return null;
    }
    return {
      key: String(matched.key),
      commitSha: String(matched?.commit?.sha ?? '').trim(),
      gateStatus: String(matched?.status?.qualityGateStatus ?? '').trim(),
      target: String(matched?.target ?? '').trim(),
    };
  }

  async getGate({
    organization = this.organization,
    projectKey = this.projectKey,
    analysisId,
  } = {}) {
    const document = await this.getJson('/api/qualitygates/project_status', {
      projectKey,
      analysisId,
      organization,
    });
    const projectStatus = document?.projectStatus;
    const conditions = (
      Array.isArray(projectStatus?.conditions) ? projectStatus.conditions : []
    ).map((condition) => ({
      metricKey: String(condition?.metricKey ?? ''),
      status: String(condition?.status ?? ''),
      actualValue: String(condition?.actualValue ?? ''),
      errorThreshold: String(condition?.errorThreshold ?? ''),
      comparator: String(condition?.comparator ?? ''),
    }));
    return {
      rawStatus: String(projectStatus?.status ?? '').trim(),
      conditions,
    };
  }

  async searchIssues(
    target,
    { organization = this.organization, projectKey = this.projectKey } = {},
  ) {
    const branchValue = target?.branch;
    const pullRequestValue = target?.pullRequest;
    if (
      (branchValue && pullRequestValue) ||
      (!branchValue && !pullRequestValue)
    ) {
      throw new SonarApiError(
        'Sonar issues query requires exactly one of branch or pullRequest',
      );
    }
    const baseQuery = {
      projects: projectKey,
      organization,
      resolved: 'false',
      types: 'BUG,VULNERABILITY,CODE_SMELL,SECURITY_HOTSPOT',
    };
    if (branchValue) {
      baseQuery.branch = branchValue;
    }
    if (pullRequestValue) {
      baseQuery.pullRequest = String(pullRequestValue);
    }
    const seen = new Set();
    const all = [];
    await this.paginate('/api/issues/search', baseQuery, async (query) => {
      const document = await this.getJson('/api/issues/search', query);
      const items = Array.isArray(document?.issues) ? document.issues : [];
      for (const issue of items) {
        const key = String(issue?.key ?? '').trim();
        if (!key) {
          throw new SonarApiError(
            'Sonar issues response contains an issue without a key',
          );
        }
        if (seen.has(key)) {
          throw new SonarApiError(
            `Sonar issues response contains duplicate issue key ${JSON.stringify(key)}`,
          );
        }
        seen.add(key);
      }
      all.push(...items);
      return { items, paging: document?.paging };
    });
    return all;
  }
}
