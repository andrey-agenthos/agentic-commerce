import { createHash } from 'node:crypto';
import {
  ApiError,
  brandGet,
  brandList,
  categoryGet,
  categoryList,
  collectionGet,
  collectionList,
  decodePublicId,
  encodePublicId,
  productGet,
  resolveList,
  type ListSpec,
  type Operation,
  type SeoAuditCode,
  type SeoAuditIssue,
  type SeoAuditRun,
  type seoAuditIgnore,
  type seoAuditIssues,
  type seoAuditRunOp,
  type seoAuditRuns,
  type seoAuditUnignore,
} from '@commerce/contracts';
import { and, db, eq, inArray, isNull, newId, schema, sql } from '@commerce/db';
import { FIELD_POLICIES, normalizeDocument } from '@commerce/rich-text';
import type { z } from 'zod';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf, writeAudit } from '../attributes/support.js';
import { invoke } from '../gateway/invoke.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { escapeLike } from '../media/rules.js';
import type { ContentDependencies } from './ports.js';
import { plain, titleOf, type TitleSubject } from './seo-meta.js';
import { loadSeoSettings, presentSeoSettings } from './seo-settings.js';

// F21 §8.9 SEO audit (slice F21.10, MVP part). A run is synchronous: it reads the pages
// (own tables), the categories, collections and brands through their admin list operations
// (never their tables), the redirects and the SEO settings, runs the checks of §8.9.2 that need
// no channel or locale, and upserts one row per issue by fingerprint. Issues of the run's scope
// not found again are resolved. Products, per-channel/per-locale checks, the schedule and the
// export come later (spec §16 "F21.10 as built").

type RunRow = schema.SeoAuditRunRow;
type IssueRow = schema.SeoAuditIssueRow;
type Severity = SeoAuditIssue['severity'];
type EntityType = SeoAuditIssue['entity']['type'];
type Settings = ReturnType<typeof presentSeoSettings>;

type Found = {
  code: SeoAuditCode;
  severity: Severity;
  entityType: EntityType;
  entityId: string;
  label: string;
  details: Record<string, unknown>;
  /** Part of the fingerprint: what tells two issues of one code and entity apart. */
  detailKey?: string;
};

type Subject = TitleSubject & {
  entityType: EntityType;
  entityId: string;
  publicId: string;
  slug: string;
  content: unknown;
};

/** `audit_config.thresholds` defaults (§8.9.1). */
export const THRESHOLDS = {
  title_max: 60,
  title_min: 15,
  description_max: 160,
  description_min: 50,
  thin_content_words: { product: 50, category: 30, collection: 30, brand: 20, page: 150 },
  slug_max: 75,
} as const;
const UNUSED_DAYS = 365;
const MAX_LIST_PAGES = 50;
const KEEP_RUNS = 30;
const SEVERITY_RANK = sql`case severity when 'error' then 0 when 'warning' then 1 else 2 end`;

const LIST_SPEC: ListSpec = {
  filters: {
    code: ['eq', 'in'],
    severity: ['eq', 'in'],
    status: ['eq', 'in'],
    entity_type: ['eq', 'in'],
  },
  sortable: ['severity', 'code', 'last_seen_at'],
  defaultSort: [
    { field: 'severity', direction: 'asc' },
    { field: 'code', direction: 'asc' },
  ],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  severity: sql`severity_rank`,
  code: sql`code`,
  last_seen_at: sql`last_seen_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'sai' },
  code: { expr: sql`code`, type: 'text' },
  severity: { expr: sql`severity`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  entity_type: { expr: sql`entity_type`, type: 'text' },
};

const ENTITY_PREFIX: Partial<Record<EntityType, string>> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
  url_redirect: 'rdr',
};

const md5 = (text: string) => createHash('md5').update(text).digest('hex');
const words = (text: string | null) => (text ? text.split(/\s+/).filter(Boolean).length : 0);

function presentRun(row: RunRow): SeoAuditRun {
  const summary = row.summary as NonNullable<SeoAuditRun['summary']> | Record<string, never>;
  return {
    id: encodePublicId('sar', row.id),
    trigger: row.trigger,
    status: row.status,
    summary: 'score' in summary ? (summary as NonNullable<SeoAuditRun['summary']>) : null,
    started_at: row.started_at?.toISOString() ?? null,
    finished_at: row.finished_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    error_message: row.error_message,
  };
}

function presentIssue(row: IssueRow): SeoAuditIssue {
  const prefix = ENTITY_PREFIX[row.entity_type];
  return {
    id: encodePublicId('sai', row.id),
    code: row.code as SeoAuditCode,
    severity: row.severity,
    entity: {
      type: row.entity_type,
      id: prefix ? encodePublicId(prefix, row.entity_id) : row.entity_id,
      label: row.entity_label,
    },
    channel_id: row.channel_id ? encodePublicId('chn', row.channel_id) : null,
    locale: row.locale,
    details: row.details,
    status: row.status,
    ignored_reason: row.ignored_reason,
    first_seen_at: new Date(row.first_seen_at).toISOString(),
    last_seen_at: new Date(row.last_seen_at).toISOString(),
    resolved_at: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
  };
}

/** Every item of an admin list operation, page by page. */
type ItemsOf<O extends Operation> = z.output<O['output']> extends { items: infer I } ? I : never;

async function listAll<O extends Operation>(
  handlers: OperationHandlers,
  op: O,
  context: OperationContext,
): Promise<ItemsOf<O>> {
  const items: unknown[] = [];
  let after: string | null = null;
  for (let index = 0; index < MAX_LIST_PAGES; index += 1) {
    const page = (await invoke(
      handlers,
      op,
      { first: 100, ...(after ? { after } : {}) } as z.input<O['input']>,
      context,
    )) as { items: unknown[]; page_info: { has_next_page: boolean; end_cursor: string | null } };
    items.push(...page.items);
    if (!page.page_info.has_next_page || !page.page_info.end_cursor) break;
    after = page.page_info.end_cursor;
  }
  return items as ItemsOf<O>;
}

/** The per-entity checks of §8.9.2 that need no channel or locale. */
function entityChecks(subject: Subject, settings: Settings, storeName: string): Found[] {
  const found: Found[] = [];
  const at = (code: SeoAuditCode, severity: Severity, details: Record<string, unknown> = {}) =>
    found.push({
      code,
      severity,
      entityType: subject.entityType,
      entityId: subject.entityId,
      label: subject.name.slice(0, 255),
      details,
    });
  const locale = 'default';
  const { title, description } = titleOf(subject, settings, locale, storeName, '');
  if (!subject.customTitle) at('MISSING_SEO_TITLE', 'info');
  if (!description) at('MISSING_META_DESCRIPTION', 'warning');
  if (title.length > THRESHOLDS.title_max)
    at('TITLE_TOO_LONG', 'warning', { length: title.length, max: THRESHOLDS.title_max });
  else if (title.length < THRESHOLDS.title_min)
    at('TITLE_TOO_SHORT', 'info', { length: title.length, min: THRESHOLDS.title_min });
  if (description && description.length > THRESHOLDS.description_max)
    at('DESCRIPTION_TOO_LONG', 'info', {
      length: description.length,
      max: THRESHOLDS.description_max,
    });
  else if (description && description.length < THRESHOLDS.description_min)
    at('DESCRIPTION_TOO_SHORT', 'info', {
      length: description.length,
      min: THRESHOLDS.description_min,
    });
  const thin: Partial<Record<EntityType, number>> = THRESHOLDS.thin_content_words;
  const minimum = thin[subject.entityType];
  const count = words(plain(subject.content));
  if (minimum !== undefined && count < minimum)
    at('THIN_CONTENT', 'info', { words: count, min: minimum });
  if (subject.slug.length > THRESHOLDS.slug_max)
    at('SLUG_TOO_LONG', 'info', { length: subject.slug.length, max: THRESHOLDS.slug_max });
  for (const block of blocksOf(subject.content)) {
    if (block.type === 'header' && (block.data as { level?: unknown }).level === 1)
      at('CONTENT_H1_PRESENT', 'info', { block_id: block.id ?? null });
  }
  return found;
}

type Block = { id?: string; type?: string; data?: Record<string, unknown> };
function blocksOf(document: unknown): Block[] {
  if (typeof document !== 'object' || document === null) return [];
  const blocks = (document as { blocks?: unknown }).blocks;
  return Array.isArray(blocks) ? (blocks as Block[]) : [];
}

/** `DUPLICATE_TITLE` / `DUPLICATE_DESCRIPTION` across all subjects (case-insensitive, trimmed). */
function duplicates(subjects: readonly Subject[], settings: Settings, storeName: string): Found[] {
  const locale = 'default';
  const groups = { title: new Map<string, Subject[]>(), description: new Map<string, Subject[]>() };
  for (const subject of subjects) {
    const meta = titleOf(subject, settings, locale, storeName, '');
    const add = (map: Map<string, Subject[]>, value: string | null) => {
      const key = value?.trim().toLowerCase();
      if (!key) return;
      map.set(key, [...(map.get(key) ?? []), subject]);
    };
    add(groups.title, meta.title);
    add(groups.description, meta.description);
  }
  const found: Found[] = [];
  for (const [kind, map] of Object.entries(groups) as [
    'title' | 'description',
    typeof groups.title,
  ][]) {
    for (const group of map.values()) {
      if (group.length < 2) continue;
      const ids = group.map((subject) => subject.publicId).sort();
      for (const subject of group) {
        const others = ids.filter((id) => id !== subject.publicId).slice(0, 20);
        found.push({
          code: kind === 'title' ? 'DUPLICATE_TITLE' : 'DUPLICATE_DESCRIPTION',
          severity: kind === 'title' ? 'warning' : 'info',
          entityType: subject.entityType,
          entityId: subject.entityId,
          label: subject.name.slice(0, 255),
          details: { duplicates: others },
          detailKey: md5(ids.join(',')),
        });
      }
    }
  }
  return found;
}

export function seoAuditHandlers(deps: ContentDependencies, handlers: OperationHandlers) {
  async function exists(type: string, id: string, context: OperationContext): Promise<boolean> {
    const op = {
      product: productGet,
      category: categoryGet,
      collection: collectionGet,
      brand: brandGet,
    }[type];
    if (!op) return true;
    try {
      await invoke(handlers, op as Operation, { id }, context);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }

  async function pageSubjects(environmentId: string): Promise<Subject[]> {
    const rows = await db
      .select({
        id: schema.page.id,
        title: schema.page.title,
        slug: schema.page.slug,
        content: schema.page.content,
        excerpt: schema.page.excerpt,
        seo_title: schema.page.seo_title,
        seo_description: schema.page.seo_description,
        type_slug: schema.pageType.slug,
        type_name: schema.pageType.name,
      })
      .from(schema.page)
      .innerJoin(schema.pageType, eq(schema.pageType.id, schema.page.page_type_id))
      .where(
        and(
          eq(schema.page.environment_id, environmentId),
          eq(schema.page.status, 'published'),
          isNull(schema.page.deleted_at),
          eq(schema.pageType.is_routable, true),
        ),
      );
    return rows.map((row) => ({
      entityType: 'page',
      entityId: row.id,
      publicId: encodePublicId('pag', row.id),
      slug: row.slug,
      content: row.content,
      type: 'page',
      name: row.title,
      customTitle: row.seo_title,
      customDescription: row.seo_description,
      text: row.excerpt ?? plain(row.content),
      templateKeys: [`page_type:${row.type_slug}`, 'page'],
      vars: { title: row.title, page_type: row.type_name, parent: '' },
    }));
  }

  async function catalogSubjects(context: OperationContext): Promise<Subject[]> {
    const [categories, collections, brands] = await Promise.all([
      listAll(handlers, categoryList, context),
      listAll(handlers, collectionList, context),
      listAll(handlers, brandList, context),
    ]);
    const subject = (
      entityType: 'category' | 'collection' | 'brand',
      prefix: string,
      item: {
        id: string;
        name: string;
        slug: string;
        description: unknown;
        seo: { title: string | null; description: string | null };
      },
      vars: Record<string, string> = {},
    ): Subject => ({
      entityType,
      entityId: decodePublicId(prefix, item.id) ?? item.id,
      publicId: item.id,
      slug: item.slug,
      content: item.description,
      type: entityType,
      name: item.name,
      customTitle: item.seo.title,
      customDescription: item.seo.description,
      text: plain(item.description),
      templateKeys: [entityType],
      vars: { name: item.name, ...vars },
    });
    return [
      ...categories
        .filter((item) => item.effective_visibility)
        .map((item) => subject('category', 'cat', item, { parent: item.parent?.name ?? '' })),
      ...collections.map((item) => subject('collection', 'col', item)),
      ...brands.filter((item) => item.is_visible).map((item) => subject('brand', 'brd', item)),
    ];
  }

  /** `BROKEN_INTERNAL_LINK` (AC-F21-28): an entity link of a page to a missing or trashed entity. */
  async function brokenLinks(
    pages: readonly Subject[],
    environmentId: string,
    context: OperationContext,
  ) {
    const found: Found[] = [];
    const live = new Set(
      (
        await db
          .select({ id: schema.page.id })
          .from(schema.page)
          .where(and(eq(schema.page.environment_id, environmentId), isNull(schema.page.deleted_at)))
      ).map((row) => row.id),
    );
    const known = new Map<string, boolean>();
    for (const page of pages) {
      let refs: { entity_type: string; id: string; path: string }[];
      try {
        refs = normalizeDocument(page.content, {
          policy: FIELD_POLICIES['page.content'],
          canWriteHtml: true,
        }).entity_refs;
      } catch {
        continue;
      }
      const blocks = blocksOf(page.content);
      for (const ref of refs) {
        const key = `${ref.entity_type}:${ref.id}`;
        let ok = known.get(key);
        if (ok === undefined) {
          if (ref.entity_type === 'page') {
            const id = decodePublicId('pag', ref.id);
            ok = id !== undefined && live.has(id);
          } else ok = await exists(ref.entity_type, ref.id, context);
          known.set(key, ok);
        }
        if (ok) continue;
        const index = /^blocks\[(\d+)\]/.exec(ref.path)?.[1];
        const blockId = index === undefined ? null : (blocks[Number(index)]?.id ?? null);
        found.push({
          code: 'BROKEN_INTERNAL_LINK',
          severity: 'error',
          entityType: 'page',
          entityId: page.entityId,
          label: page.name.slice(0, 255),
          details: { link: `entity:${ref.entity_type}/${ref.id}`, block_id: blockId },
          detailKey: key,
        });
      }
    }
    return found;
  }

  async function redirectIssues(
    environmentId: string,
    context: OperationContext,
  ): Promise<Found[]> {
    const rows = await db
      .select()
      .from(schema.urlRedirect)
      .where(eq(schema.urlRedirect.environment_id, environmentId));
    const sources = new Set(
      rows
        .filter((row) => row.is_enabled && row.match_type === 'exact')
        .map((row) => row.source_path_normalized),
    );
    const cutoff = Date.now() - UNUSED_DAYS * 24 * 3_600_000;
    const found: Found[] = [];
    for (const row of rows) {
      const at = (code: SeoAuditCode, severity: Severity, details: Record<string, unknown>) =>
        found.push({
          code,
          severity,
          entityType: 'url_redirect',
          entityId: row.id,
          label: row.source_path.slice(0, 255),
          details,
        });
      if (row.is_enabled && row.target_type === 'path' && row.target_path) {
        const target = row.target_path.split('?')[0]?.toLowerCase().replace(/\/+$/, '') || '/';
        if (sources.has(target))
          at('REDIRECT_TARGET_NOT_FOUND', 'error', { target: row.target_path, reason: 'chain' });
      }
      if (
        row.is_enabled &&
        row.target_type === 'entity' &&
        row.target_entity_type &&
        row.target_entity_id
      ) {
        const prefix = ENTITY_PREFIX[row.target_entity_type as EntityType];
        const ok =
          row.target_entity_type === 'page'
            ? (
                await db
                  .select({ id: schema.page.id })
                  .from(schema.page)
                  .where(
                    and(eq(schema.page.id, row.target_entity_id), isNull(schema.page.deleted_at)),
                  )
                  .limit(1)
              ).length > 0
            : !prefix ||
              (await exists(
                row.target_entity_type,
                encodePublicId(prefix, row.target_entity_id),
                context,
              ));
        if (!ok)
          at('REDIRECT_TARGET_NOT_FOUND', 'error', {
            target: `entity:${row.target_entity_type}`,
            reason: 'not_found',
          });
      }
      const idle = row.last_hit_at ? row.last_hit_at.getTime() < cutoff : true;
      if (row.created_at.getTime() < cutoff && idle)
        at('REDIRECT_UNUSED', 'info', { hit_count: row.hit_count });
    }
    return found;
  }

  async function run(
    environmentId: string,
    trigger: RunRow['trigger'],
    context: OperationContext,
  ): Promise<RunRow> {
    const running = await db
      .select({ id: schema.seoAuditRun.id })
      .from(schema.seoAuditRun)
      .where(
        and(
          eq(schema.seoAuditRun.environment_id, environmentId),
          eq(schema.seoAuditRun.status, 'running'),
          sql`${schema.seoAuditRun.started_at} > now() - interval '15 minutes'`,
        ),
      )
      .limit(1);
    if (running.length > 0) throw new ApiError({ code: 'CONFLICT' });
    const actor = context.principal.actor;
    const startedAt = new Date();
    const [created] = await db
      .insert(schema.seoAuditRun)
      .values({
        environment_id: environmentId,
        trigger,
        status: 'running',
        started_at: startedAt,
        created_by_type: actor.type as RunRow['created_by_type'],
        created_by_id: actor.id,
      })
      .returning();
    const runRow = created as RunRow;
    const loaded = await loadSeoSettings(environmentId);
    const settings = presentSeoSettings(loaded);
    const storeName = settings.organization.name ?? '';
    const pages = await pageSubjects(environmentId);
    const subjects = [...pages, ...(await catalogSubjects(context))];
    const found: Found[] = [
      ...subjects.flatMap((subject) => entityChecks(subject, settings, storeName)),
      ...duplicates(subjects, settings, storeName),
      ...(await brokenLinks(pages, environmentId, context)),
      ...(await redirectIssues(environmentId, context)),
    ];
    if (!settings.organization.name || !settings.organization.logo_asset_id) {
      found.push({
        code: 'MISSING_ORGANIZATION_DATA',
        severity: 'info',
        entityType: 'seo_settings',
        entityId: environmentId,
        label: 'seo_settings',
        details: {
          missing: [
            ...(settings.organization.name ? [] : ['name']),
            ...(settings.organization.logo_asset_id ? [] : ['logo']),
          ],
        },
      });
    }
    const configured = (loaded.audit_config as { disabled_checks?: unknown }).disabled_checks;
    const disabled = new Set(Array.isArray(configured) ? (configured as string[]) : []);
    const issues = found.filter((issue) => !disabled.has(issue.code));

    let created_ = 0;
    const seen = new Set<string>();
    for (const issue of issues) {
      const fingerprint = md5(
        [issue.code, issue.entityType, issue.entityId, '', '', issue.detailKey ?? ''].join('|'),
      );
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const detailsHash = md5(JSON.stringify(issue.details));
      // An ignored issue stays ignored while its details are the same; otherwise it (re)opens.
      const result = await db.execute<{ inserted: boolean }>(sql`
        insert into seo_audit_issue (id, environment_id, fingerprint, code, severity, entity_type,
          entity_id, entity_label, details, details_hash, status, first_seen_run_id,
          last_seen_run_id, first_seen_at, last_seen_at)
        values (${newId()}, ${environmentId}, ${fingerprint}, ${issue.code}, ${issue.severity},
          ${issue.entityType}, ${issue.entityId}, ${issue.label}, ${JSON.stringify(issue.details)}::jsonb,
          ${detailsHash}, 'open', ${runRow.id}, ${runRow.id}, ${startedAt}, ${startedAt})
        on conflict (environment_id, fingerprint) do update set
          severity = excluded.severity,
          entity_label = excluded.entity_label,
          details = excluded.details,
          details_hash = excluded.details_hash,
          last_seen_run_id = excluded.last_seen_run_id,
          last_seen_at = excluded.last_seen_at,
          resolved_at = null,
          status = case
            when seo_audit_issue.status = 'ignored'
              and seo_audit_issue.details_hash = excluded.details_hash then 'ignored'
            else 'open' end,
          ignored_reason = case
            when seo_audit_issue.status = 'ignored'
              and seo_audit_issue.details_hash = excluded.details_hash
              then seo_audit_issue.ignored_reason
            else null end
        returning (xmax = 0) as inserted`);
      if (result.rows[0]?.inserted) created_ += 1;
    }
    const resolved = await db.execute<{ id: string }>(sql`
      update seo_audit_issue set status = 'resolved', resolved_at = now()
      where environment_id = ${environmentId} and status <> 'resolved'
        and last_seen_run_id <> ${runRow.id}
      returning id`);

    const count = (severity: Severity) =>
      issues.filter((issue) => issue.severity === severity).length;
    const byCode: Record<string, number> = {};
    for (const issue of issues) byCode[issue.code] = (byCode[issue.code] ?? 0) + 1;
    const checked = subjects.length;
    const errors = count('error');
    const warnings = count('warning');
    const score = Math.max(
      0,
      Math.min(100, Math.round(100 * (1 - (errors * 5 + warnings) / Math.max(1, checked * 2)))),
    );
    const [finished] = await db
      .update(schema.seoAuditRun)
      .set({
        status: 'completed',
        finished_at: new Date(),
        progress: { entities_total: checked, entities_done: checked },
        summary: {
          error: errors,
          warning: warnings,
          info: count('info'),
          by_code: byCode,
          new: created_,
          resolved: resolved.rows.length,
          entities_checked: checked,
          score,
        },
      })
      .where(eq(schema.seoAuditRun.id, runRow.id))
      .returning();
    await db.execute(sql`
      delete from seo_audit_run where environment_id = ${environmentId} and id in (
        select id from seo_audit_run where environment_id = ${environmentId}
        order by created_at desc offset ${KEEP_RUNS})
        and id not in (select first_seen_run_id from seo_audit_issue where environment_id = ${environmentId})
        and id not in (select last_seen_run_id from seo_audit_issue where environment_id = ${environmentId})`);
    return finished as RunRow;
  }

  async function setStatus(
    ids: readonly string[],
    to: 'ignored' | 'open',
    reason: string | null,
    context: OperationContext,
  ): Promise<number> {
    const environment = environmentOf(context);
    const uuids = ids.flatMap((id) => {
      const uuid = decodePublicId('sai', id);
      return uuid ? [uuid] : [];
    });
    if (uuids.length === 0) return 0;
    const actor = context.principal.actor;
    const rows = await db
      .update(schema.seoAuditIssue)
      .set(
        to === 'ignored'
          ? {
              status: 'ignored',
              ignored_reason: reason,
              ignored_by_type: actor.type,
              ignored_by_id: actor.id,
            }
          : { status: 'open', ignored_reason: null, ignored_by_type: null, ignored_by_id: null },
      )
      .where(
        and(
          eq(schema.seoAuditIssue.environment_id, environment.id),
          inArray(schema.seoAuditIssue.id, uuids),
          eq(schema.seoAuditIssue.status, to === 'ignored' ? 'open' : 'ignored'),
        ),
      )
      .returning({ id: schema.seoAuditIssue.id });
    return rows.length;
  }

  return {
    run: (async (_input, context) => {
      const environment = environmentOf(context);
      const row = await run(environment.id, 'manual', context);
      await writeAudit(deps.audit, context, {
        operation: 'seo_audit.run',
        action: 'execute',
        resource: { type: 'seo_audit_run', id: row.id },
        after: row,
      });
      return presentRun(row);
    }) satisfies OperationHandler<typeof seoAuditRunOp>,

    runs: (async (input, context) => {
      const environment = environmentOf(context);
      const rows = await db
        .select()
        .from(schema.seoAuditRun)
        .where(eq(schema.seoAuditRun.environment_id, environment.id))
        .orderBy(sql`created_at desc`)
        .limit(input.first ?? 10);
      return { items: rows.map(presentRun) };
    }) satisfies OperationHandler<typeof seoAuditRuns>,

    issues: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'seo_audit.issues',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`entity_label ilike ${`%${escapeLike(list.search)}%`}`
        : sql`true`;
      // Open issues unless the filter names a status.
      const status = JSON.stringify(list.filter ?? null).includes('status')
        ? sql`true`
        : sql`status = 'open'`;
      const where = sql`environment_id = ${environment.id} and ${status}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<IssueRow & { severity_rank: number }>(sql`
        select * from (select *, ${SEVERITY_RANK} as severity_rank from seo_audit_issue) issue
        where ${where} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)} limit ${list.first + 1}`);
      const rows = found.rows.map((row) => ({ ...row, severity: row.severity_rank }));
      const page = buildPage(rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from seo_audit_issue where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const byId = new Map(found.rows.map((row) => [row.id, row]));
      return {
        items: page.items.map((row) => presentIssue(byId.get(row.id) as IssueRow)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof seoAuditIssues>,

    ignore: (async (input, context) => ({
      count: await setStatus(input.issue_ids, 'ignored', input.reason ?? null, context),
    })) satisfies OperationHandler<typeof seoAuditIgnore>,

    unignore: (async (input, context) => ({
      count: await setStatus(input.issue_ids, 'open', null, context),
    })) satisfies OperationHandler<typeof seoAuditUnignore>,
  };
}
