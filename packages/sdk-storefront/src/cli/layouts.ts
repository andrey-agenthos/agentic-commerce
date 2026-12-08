import { validateDefinitions, type Issue } from '@commerce/layouts';
import type { DefinitionSet } from '../define.js';

// F27.7 `layouts check | push` (BR-F27-43). `check` validates the definition set locally with the
// same library as the server (F27.1) and, given an API, asks for a dry-run compatibility report:
// breaking changes that affect layouts fail the build unless `--allow-breaking`. `push` applies
// the set (idempotent, BR-F27-02) and runs in CI before the new build goes live.

export const SDK_NAME = '@commerce/sdk-storefront';
export const SDK_VERSION = '0.1.0';

export type ApiOptions = {
  /** The environment host, e.g. `https://shop-production.api.example.com`. */
  apiUrl: string;
  /** A secret or restricted key holding `layout_definitions:write`. */
  apiKey: string;
  /** The storefront client key. */
  client: string;
  fetch?: typeof globalThis.fetch;
  source?: { git_sha?: string; branch?: string; ci_run_url?: string };
};

type ReportChange = { kind: string; path: string; class: 'non_breaking' | 'warning' | 'breaking' };
export type CompatibilityReport = {
  from_version: number | null;
  to_version: number | null;
  changes: ReportChange[];
  affected: { layout_id: string; reasons: unknown[] }[];
};

export type CheckResult = {
  ok: boolean;
  /** Local validation issues (§8.1, BR-F27-01). */
  issues: Issue[];
  /** The server's dry-run report, when an API was given. */
  report: CompatibilityReport | null;
  breaking: boolean;
  messages: string[];
};

export type PushResult = CheckResult & {
  version: { id: string; number: number } | null;
  unchanged: boolean;
};

type PushBody = {
  version: { id: string; number: number } | null;
  unchanged: boolean;
  report: CompatibilityReport;
};

async function callPush(
  api: ApiOptions,
  definitions: DefinitionSet,
  flags: { dry_run: boolean; allow_breaking: boolean },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const send = api.fetch ?? globalThis.fetch.bind(globalThis);
  const response = await send(
    `${api.apiUrl.replace(/\/+$/, '')}/admin/api/layout-definition/push`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${api.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        client_key: api.client,
        definitions,
        sdk_name: SDK_NAME,
        sdk_version: SDK_VERSION,
        ...(api.source ? { source: api.source } : {}),
        ...flags,
      }),
    },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const isBreaking = (report: CompatibilityReport) =>
  report.affected.length > 0 && report.changes.some((change) => change.class === 'breaking');

function describe(report: CompatibilityReport): string[] {
  return [
    ...report.changes.map((change) => `${change.class}: ${change.kind} ${change.path}`),
    ...report.affected.map((layout) => `affected layout ${layout.layout_id}`),
  ];
}

function apiError(body: Record<string, unknown>): string[] {
  const errors = (body['errors'] as { code: string; field?: string }[] | undefined) ?? [];
  return errors.map((error) => `${error.code}${error.field ? ` at ${error.field}` : ''}`);
}

/** `layouts check`: local validation, then the server's dry run when `api` is given. */
export async function checkDefinitions(
  definitions: DefinitionSet,
  options: { api?: ApiOptions; allowBreaking?: boolean } = {},
): Promise<CheckResult> {
  const local = validateDefinitions(definitions);
  if (!local.valid) {
    return {
      ok: false,
      issues: local.issues,
      report: null,
      breaking: false,
      messages: local.issues.map((issue) => `${issue.code} at definitions.${issue.path}`),
    };
  }
  if (!options.api) return { ok: true, issues: [], report: null, breaking: false, messages: [] };
  const { status, body } = await callPush(options.api, definitions, {
    dry_run: true,
    allow_breaking: options.allowBreaking ?? false,
  });
  if (status !== 200) {
    return { ok: false, issues: [], report: null, breaking: false, messages: apiError(body) };
  }
  const report = (body as unknown as PushBody).report;
  const breaking = isBreaking(report);
  return {
    ok: !breaking || (options.allowBreaking ?? false),
    issues: [],
    report,
    breaking,
    messages: describe(report),
  };
}

/** `layouts push`: validates locally, then applies the set. */
export async function pushDefinitions(
  definitions: DefinitionSet,
  api: ApiOptions,
  options: { allowBreaking?: boolean } = {},
): Promise<PushResult> {
  const checked = await checkDefinitions(definitions);
  if (!checked.ok) return { ...checked, version: null, unchanged: false };
  const { status, body } = await callPush(api, definitions, {
    dry_run: false,
    allow_breaking: options.allowBreaking ?? false,
  });
  if (status !== 200) {
    return {
      ok: false,
      issues: [],
      report: null,
      breaking: apiError(body).some((line) => line.startsWith('LAYOUT_DEFINITIONS_BREAKING')),
      messages: apiError(body),
      version: null,
      unchanged: false,
    };
  }
  const pushed = body as unknown as PushBody;
  return {
    ok: true,
    issues: [],
    report: pushed.report,
    breaking: isBreaking(pushed.report),
    messages: describe(pushed.report),
    version: pushed.version,
    unchanged: pushed.unchanged,
  };
}
