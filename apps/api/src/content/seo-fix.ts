// F21.15 MCP composites, part 2: `content.route_debug` and `seo.fix_issues` (F21 §9.7).
import {
  ApiError,
  brandGet,
  brandUpdate,
  categoryGet,
  categoryUpdate,
  collectionGet,
  collectionUpdate,
  decodePublicId,
  encodePublicId,
  pageGet,
  pageUpdate,
  productGet,
  productUpdate,
  SEO_FIXABLE_CODES,
  urlRedirectTest,
  type contentRouteDebug,
  type RouteResult,
  type seoFixIssues,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import { invoke } from '../gateway/invoke.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { thresholdsOf, type Thresholds } from './seo-audit-checks.js';
import { loadSeoSettings, presentSeoSettings } from './seo-settings.js';

type FixableCode = (typeof SEO_FIXABLE_CODES)[number];
type Field = 'seo_title' | 'seo_description';
type Kind = 'product' | 'page' | 'category' | 'collection' | 'brand';
type FixInput = z.output<(typeof seoFixIssues)['input']>;
type FixOutput = z.output<(typeof seoFixIssues)['output']>;
type ItemError = NonNullable<FixOutput['results'][number]['error']>;

const KINDS: readonly Kind[] = ['product', 'page', 'category', 'collection', 'brand'];
const PREFIX: Record<Kind, string> = {
  product: 'prd',
  page: 'pag',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
};
const WRITE: Record<Kind, string> = {
  product: 'products:write',
  page: 'pages:write',
  category: 'categories:write',
  collection: 'collections:write',
  brand: 'brands:write',
};

const fieldOf = (code: FixableCode): Field =>
  code === 'MISSING_SEO_TITLE' || code.startsWith('TITLE_') ? 'seo_title' : 'seo_description';
const limitsOf = (field: Field, thresholds: Thresholds) =>
  field === 'seo_title'
    ? { min: thresholds.title_min, max: thresholds.title_max }
    : { min: thresholds.description_min, max: thresholds.description_max };

function itemError(error: unknown): ItemError {
  if (!(error instanceof ApiError)) throw error;
  const first = error.items[0];
  return {
    code: first?.code ?? 'INTERNAL',
    field: first?.field ?? null,
    message: first?.message ?? '',
  };
}

/** The path and query of a full URL or a path. */
export function pathOfUrl(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      throw new ApiError({ code: 'INVALID', field: 'url' });
    }
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

type DebugRoute = (
  input: { path: string; channel?: string | undefined; locale?: string | undefined },
  context: OperationContext,
) => Promise<RouteResult>;

export function seoFixHandlers(handlers: OperationHandlers, debugRoute: DebugRoute) {
  const routeDebug: OperationHandler<typeof contentRouteDebug> = async (input, context) => {
    const path = pathOfUrl(input.url);
    const scope = {
      ...(input.channel_id === undefined ? {} : { channel_id: input.channel_id }),
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    };
    const redirectTest = await invoke(handlers, urlRedirectTest, { path, ...scope }, context);
    const route = await debugRoute(
      { path, channel: input.channel_id, locale: input.locale },
      context,
    );
    return { path, redirect_test: redirectTest, route };
  };

  async function current(kind: Kind, id: string, context: OperationContext) {
    switch (kind) {
      case 'product':
        return invoke(handlers, productGet, { id }, context);
      case 'page':
        return invoke(handlers, pageGet, { id }, context);
      case 'category':
        return invoke(handlers, categoryGet, { id }, context);
      case 'collection':
        return invoke(handlers, collectionGet, { id }, context);
      case 'brand':
        return invoke(handlers, brandGet, { id }, context);
    }
  }

  async function write(
    kind: Kind,
    id: string,
    field: Field,
    value: string,
    context: OperationContext,
  ): Promise<void> {
    const change = { id, [field]: value };
    switch (kind) {
      case 'product':
        await invoke(
          handlers,
          productUpdate,
          { id, seo: field === 'seo_title' ? { title: value } : { description: value } },
          context,
        );
        return;
      case 'page':
        await invoke(handlers, pageUpdate, change, context);
        return;
      case 'category':
        await invoke(handlers, categoryUpdate, change, context);
        return;
      case 'collection':
        await invoke(handlers, collectionUpdate, change, context);
        return;
      case 'brand':
        await invoke(handlers, brandUpdate, change, context);
        return;
    }
  }

  const fixIssues: OperationHandler<typeof seoFixIssues> = async (input: FixInput, context) => {
    const environment = environmentOf(context);
    const limits = thresholdsOf(
      presentSeoSettings(await loadSeoSettings(environment.id)).audit_config,
    );
    const codes = input.codes ?? [...SEO_FIXABLE_CODES];
    const open = and(
      eq(schema.seoAuditIssue.environment_id, environment.id),
      eq(schema.seoAuditIssue.status, 'open'),
      inArray(schema.seoAuditIssue.code, codes),
      inArray(schema.seoAuditIssue.entity_type, [...KINDS]),
    );

    if (!input.apply) {
      const rows = await db
        .select()
        .from(schema.seoAuditIssue)
        .where(open)
        .orderBy(
          sql`case ${schema.seoAuditIssue.severity} when 'error' then 0 when 'warning' then 1 else 2 end`,
          schema.seoAuditIssue.code,
          schema.seoAuditIssue.id,
        )
        .limit(input.limit);
      const proposals: FixOutput['proposals'] = [];
      for (const row of rows) {
        const kind = row.entity_type as Kind;
        const id = encodePublicId(PREFIX[kind], row.entity_id);
        const code = row.code as FixableCode;
        const field = fieldOf(code);
        let value: string | null;
        try {
          // Admin outputs carry the stored values as `seo.title` / `seo.description`.
          const entity = (await current(kind, id, context)) as {
            seo?: { title?: string | null; description?: string | null };
          };
          value = (field === 'seo_title' ? entity.seo?.title : entity.seo?.description) ?? null;
        } catch (error) {
          // The entity went away since the audit: the next run resolves the issue.
          if (error instanceof ApiError && error.status === 404) continue;
          throw error;
        }
        proposals.push({
          issue_id: encodePublicId('sai', row.id),
          code,
          entity: { type: kind, id, label: row.entity_label },
          field,
          current: value,
          ...limitsOf(field, limits),
        });
      }
      return { proposals, results: [] };
    }

    if (!input.fixes) throw new ApiError({ code: 'REQUIRED', field: 'fixes' });
    const wanted = input.fixes.flatMap((fix) => {
      const uuid = decodePublicId('sai', fix.issue_id);
      return uuid ? [uuid] : [];
    });
    const rows =
      wanted.length === 0
        ? []
        : await db
            .select()
            .from(schema.seoAuditIssue)
            .where(and(open, inArray(schema.seoAuditIssue.id, wanted)));
    const byId = new Map(rows.map((row) => [encodePublicId('sai', row.id), row]));
    const results: FixOutput['results'] = [];
    for (const fix of input.fixes) {
      const row = byId.get(fix.issue_id);
      if (!row) {
        results.push({
          issue_id: fix.issue_id,
          status: 'skipped',
          error: itemError(new ApiError({ code: 'NOT_FOUND', field: 'issue_id' })),
        });
        continue;
      }
      const kind = row.entity_type as Kind;
      const field = fieldOf(row.code as FixableCode);
      const { min, max } = limitsOf(field, limits);
      if (fix.value.length < min || fix.value.length > max) {
        results.push({
          issue_id: fix.issue_id,
          status: 'invalid',
          error: itemError(
            new ApiError({
              code: 'INVALID',
              field: 'value',
              details: { reason: 'length', min, max, length: fix.value.length },
            }),
          ),
        });
        continue;
      }
      if (!context.principal.permissions.has(WRITE[kind])) {
        results.push({
          issue_id: fix.issue_id,
          status: 'failed',
          error: itemError(
            new ApiError({ code: 'PERMISSION_DENIED', details: { permission: WRITE[kind] } }),
          ),
        });
        continue;
      }
      try {
        await db.transaction(() =>
          write(kind, encodePublicId(PREFIX[kind], row.entity_id), field, fix.value, context),
        );
        results.push({ issue_id: fix.issue_id, status: 'applied', error: null });
      } catch (error) {
        results.push({ issue_id: fix.issue_id, status: 'failed', error: itemError(error) });
      }
    }
    return { proposals: [], results };
  };

  return { routeDebug, fixIssues };
}
