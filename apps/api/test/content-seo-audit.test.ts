import { db, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/** F21.10 SEO audit (MVP part): run, issues, duplicates, broken links, ignore (AC-F21-26–28). */

type Issue = {
  id: string;
  code: string;
  severity: string;
  status: string;
  entity: { type: string; id: string; label: string };
  details: Record<string, unknown>;
};
type Page = { id: string; version: number };

let app: CatalogApp;
let seo: string;
let reader: string;
let pages: string;
let typeId: string;

async function page(body: Json): Promise<Page> {
  const made = await app.call(pages, 'POST', '/page', { page_type_id: typeId, ...body });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const created = made.body as Page;
  const published = await app.call(pages, 'POST', `/page/${created.id}/publish`, {});
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return published.body as Page;
}
async function runAudit() {
  const ran = await app.call(seo, 'POST', '/seo-audit/run', {});
  expect(ran.status, JSON.stringify(ran.body)).toBe(200);
  return ran.body as { id: string; status: string; summary: Record<string, number> };
}
async function issues(query = '') {
  const found = await app.call(reader, 'GET', `/seo-audit/issues?first=100${query}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return (found.body as { items: Issue[] }).items;
}
const where = (filter: Json) => `&filter=${encodeURIComponent(JSON.stringify(filter))}`;
const of = (list: Issue[], code: string, entityId: string) =>
  list.find((issue) => issue.code === code && issue.entity.id === entityId);

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-seo-audit' });
  // F05 store settings exist in every provisioned environment (channel.list reads them).
  await app.inEnvironment(() =>
    db
      .insert(schema.storeSettings)
      .values({ environment_id: app.env.id, store_name: 'Shop', default_country: 'BA' }),
  );
  seo = await app.seedKey(['seo:read', 'seo:write']);
  reader = await app.seedKey(['seo:read']);
  pages = await app.seedKey([
    'pages:read',
    'pages:write',
    'pages:publish',
    'pages:delete',
    'page_types:read',
    'page_types:write',
  ]);
  const type = await app.call(pages, 'POST', '/page-type', {
    name: uniqueName('Guide'),
    url_prefix: 'guide',
  });
  expect(type.status, JSON.stringify(type.body)).toBe(201);
  typeId = (type.body as { id: string }).id;
}, 120_000);
afterAll(() => app.stop());

describe('SEO audit (F21 §8.9)', () => {
  it('AC-F21-26: reports duplicate titles and resolves them after a rename', async () => {
    const title = uniqueName('Sizing');
    const first = await page({ title, slug: 'sizing-a' });
    const second = await page({ title, slug: 'sizing-b' });
    const run = await runAudit();
    expect(run.status).toBe('completed');
    expect(run.summary['entities_checked']).toBeGreaterThanOrEqual(2);
    const found = await issues(where({ code: { eq: 'DUPLICATE_TITLE' } }));
    expect(of(found, 'DUPLICATE_TITLE', first.id)?.details).toEqual({ duplicates: [second.id] });
    expect(of(found, 'DUPLICATE_TITLE', second.id)?.details).toEqual({ duplicates: [first.id] });

    const renamed = await app.call(pages, 'PATCH', `/page/${second.id}`, {
      title: uniqueName('Sizing chart for shoes'),
      expected_version: second.version,
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    await runAudit();
    expect(of(await issues(), 'DUPLICATE_TITLE', first.id)).toBeUndefined();
    const resolved = await issues(where({ status: { eq: 'resolved' } }));
    expect(of(resolved, 'DUPLICATE_TITLE', first.id)?.status).toBe('resolved');
    expect(of(resolved, 'DUPLICATE_TITLE', second.id)?.status).toBe('resolved');
  });

  it('AC-F21-28: reports a link to a trashed page with its block id', async () => {
    const target = await page({ title: uniqueName('Old offer'), slug: 'old-offer' });
    const linking = await page({
      title: uniqueName('Offers'),
      slug: 'offers',
      content: {
        blocks: [
          { type: 'paragraph', data: { text: 'Hello' } },
          {
            type: 'paragraph',
            data: { text: `See <a href="entity:page/${target.id}">the old offer</a>` },
          },
        ],
      },
    });
    const trashed = await app.call(pages, 'DELETE', `/page/${target.id}`, {});
    expect(trashed.status, JSON.stringify(trashed.body)).toBe(200);
    await runAudit();
    // The normalizer gives the blocks their own ids: the issue names the linking block's.
    const stored = await app.call(pages, 'GET', `/page/${linking.id}`);
    const blocks = (stored.body['content'] as { blocks: { id: string }[] }).blocks;
    const broken = of(await issues(), 'BROKEN_INTERNAL_LINK', linking.id);
    expect(broken).toMatchObject({
      severity: 'error',
      details: { link: `entity:page/${target.id}`, block_id: blocks[1]?.id },
    });
  });

  it('AC-F21-27: an ignored issue stays ignored until its details change', async () => {
    const short = await page({ title: 'Ab', slug: `ab-${String(Date.now())}` });
    await runAudit();
    const issue = of(await issues(), 'TITLE_TOO_SHORT', short.id);
    expect(issue).toBeDefined();
    const denied = await app.call(reader, 'POST', '/seo-audit/ignore', {
      issue_ids: [issue?.id],
    });
    expect(denied.status).toBe(403);
    const ignored = await app.call(seo, 'POST', '/seo-audit/ignore', {
      issue_ids: [issue?.id],
      reason: 'Brand name',
    });
    expect(ignored.body).toEqual({ count: 1 });
    await runAudit();
    const still = of(
      await issues(where({ status: { eq: 'ignored' } })),
      'TITLE_TOO_SHORT',
      short.id,
    );
    expect(still?.status).toBe('ignored');

    const renamed = await app.call(pages, 'PATCH', `/page/${short.id}`, {
      title: 'Abc',
      expected_version: short.version,
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    await runAudit();
    expect(of(await issues(), 'TITLE_TOO_SHORT', short.id)?.status).toBe('open');
  });

  it('lists runs newest first', async () => {
    const runs = await app.call(reader, 'GET', '/seo-audit/runs?first=2');
    expect(runs.status).toBe(200);
    const items = (runs.body as { items: { status: string; summary: unknown }[] }).items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ status: 'completed' });
  });

  it('proposes and applies a meta description (F21.15 seo.fix_issues)', async () => {
    const fixer = await app.seedKey(['seo:read', 'pages:read', 'pages:write']);
    const target = await page({ title: uniqueName('Returns and exchanges policy') });
    await runAudit();
    const proposed = await app.call(fixer, 'POST', '/seo/fix-issues', {
      codes: ['MISSING_META_DESCRIPTION'],
      limit: 50,
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
    type Proposal = {
      issue_id: string;
      entity: { id: string };
      field: string;
      min: number;
      max: number;
      current: string | null;
    };
    const proposal = (proposed.body['proposals'] as Proposal[]).find(
      (entry) => entry.entity.id === target.id,
    );
    expect(proposal).toMatchObject({ field: 'seo_description', current: null, min: 50, max: 160 });
    const issueId = (proposal as Proposal).issue_id;
    const text = 'Return any item within 14 days for a refund or an exchange, free of charge.';

    const denied = await app.call(seo, 'POST', '/seo/fix-issues', {
      apply: true,
      fixes: [{ issue_id: issueId, value: text }],
    });
    expect(denied.body['results']).toMatchObject([
      { issue_id: issueId, status: 'failed', error: { code: 'PERMISSION_DENIED' } },
    ]);
    const applied = await app.call(fixer, 'POST', '/seo/fix-issues', {
      apply: true,
      fixes: [
        { issue_id: issueId, value: 'Too short' },
        { issue_id: issueId, value: text },
      ],
    });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body['results']).toMatchObject([
      { status: 'invalid', error: { code: 'INVALID', field: 'value' } },
      { status: 'applied', error: null },
    ]);
    const stored = await app.call(pages, 'GET', `/page/${target.id}`);
    expect(stored.body['seo']).toMatchObject({ description: text });
    await runAudit();
    expect(of(await issues(), 'MISSING_META_DESCRIPTION', target.id)).toBeUndefined();
  });
});
