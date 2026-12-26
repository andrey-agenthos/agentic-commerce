import 'reflect-metadata';
import {
  decodePublicId,
  encodePublicId,
  type AuditEntry,
  type AuditExport,
  type Organization,
} from '@commerce/contracts';
import {
  db,
  ensureAuditPartitions,
  newId,
  purgeAuditLog,
  runInScope,
  schema,
  sql,
  verifyAuditChains,
} from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseAuditWriter, type AuditEntry as WriteEntry } from '../src/audit/index.js';
import {
  AuditExportRunner,
  FixedRetention,
  InMemoryExportStorage,
  type ExportMailer,
} from '../src/audit-log/index.js';
import { readCodeFor } from '../src/audit-log/audit-log.handlers.js';
import { csvCell } from '../src/audit-log/export-runner.js';
import { createUser, ORG_HOST, startOrgApp, type OrgTestApp } from './support/org-app.js';

const storage = new InMemoryExportStorage();
const mails: { template: string; to: string; params: Record<string, string> }[] = [];
const mailer: ExportMailer = {
  send: (message) => {
    mails.push({ template: message.template, to: message.to, params: { ...message.params } });
    return Promise.resolve();
  },
};
let retentionDays = 365;
let exportAllowed = true;
let test: OrgTestApp;
let runner: AuditExportRunner;

beforeAll(async () => {
  runner = new AuditExportRunner({
    storage,
    mailer,
    retention: { retentionDays: () => Promise.resolve(retentionDays) },
    now: () => new Date(),
  });
  test = await startOrgApp({
    auditLog: {
      storage,
      mailer,
      retention: { retentionDays: () => Promise.resolve(retentionDays) },
      entitlements: {
        has: (_org, key) => Promise.resolve(key !== 'audit_log.export' || exportAllowed),
        limit: () => Promise.resolve(null),
      },
      maxExportRows: 50,
    },
  });
});
afterAll(async () => {
  await test.close();
});

type Json = Record<string, unknown>;
async function call(
  url: string,
  caller: { user: string; org: string; permissions?: string[] },
  method: 'GET' | 'POST' = 'GET',
  body?: Json,
) {
  const response = await test.app.inject({
    method,
    url: `/org/api${url}`,
    headers: {
      host: ORG_HOST,
      'x-test-user': caller.user,
      'x-test-org': caller.org,
      'x-test-permissions': (caller.permissions ?? ['org.audit_log:read']).join(','),
    },
    ...(body && { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function newOrganization(name: string) {
  const user = await createUser();
  const created = await test.app.inject({
    method: 'POST',
    url: '/org/api/organization',
    headers: { host: ORG_HOST, 'x-test-user': user.id },
    payload: { name, default_region_code: 'eu-central' },
  });
  const org = created.json<Organization>();
  const organizationId = decodePublicId('org', org.id) as string;
  return { user, organizationId, caller: { user: user.id, org: organizationId } };
}

function entry(organizationId: string, overrides: Partial<WriteEntry> = {}): WriteEntry {
  return {
    operation: 'product.update',
    action: 'update',
    organizationId,
    resource: { type: 'product', id: newId(), display: 'Linen Shirt' },
    actor: { type: 'user', id: newId(), display: 'anna@acme.com' },
    before: { title: 'Shirt' },
    after: { title: 'Linen Shirt' },
    requestId: 'req_1',
    ...overrides,
  };
}

async function write(organizationId: string, entries: WriteEntry[], at?: Date) {
  const writer = new DatabaseAuditWriter(at ? () => at : undefined);
  await runInScope({ kind: 'organization', organizationId }, async () => {
    for (const item of entries) await writer.write(item);
  });
}

const list = (caller: { user: string; org: string; permissions?: string[] }, query = '') =>
  call(`/audit-log${query}`, caller);

describe('audit_log.list and get (F02 §9.9)', () => {
  it('filters by operation prefix, category, outcome, actor and impersonation, and searches', async () => {
    const { caller, organizationId } = await newOrganization('Audit List Co');
    const support = newId();
    await write(organizationId, [
      entry(organizationId, {
        operation: 'order.refund',
        resource: { type: 'order', id: newId(), display: 'Order #1001' },
      }),
      entry(organizationId, {
        operation: 'order.cancel',
        outcome: 'failure',
        errorCode: 'CONFLICT',
      }),
      entry(organizationId, { operation: 'role.delete', category: 'access', outcome: 'denied' }),
      entry(organizationId, {
        operation: 'product.update',
        impersonation: { userId: support, supportAccessGrantId: newId() },
        actor: { type: 'platform_support', id: support, display: 'jane@platform' },
      }),
    ]);
    const all = await list(caller);
    expect(all.status).toBe(200);
    const orgItems = (all.body['items'] as AuditEntry[]).filter(
      (e) => e.operation !== 'organization.create',
    );
    expect(orgItems).toHaveLength(4);
    // Newest first.
    const times = (all.body['items'] as AuditEntry[]).map((e) => e.occurred_at);
    expect([...times].sort().reverse()).toEqual(times);

    const orders = await list(caller, '?operations=order.');
    expect((orders.body['items'] as AuditEntry[]).map((e) => e.operation).sort()).toEqual([
      'order.cancel',
      'order.refund',
    ]);
    const denied = await list(caller, '?categories=access&outcomes=denied');
    expect((denied.body['items'] as AuditEntry[]).map((e) => e.operation)).toEqual(['role.delete']);
    // AC-F02-33: "Support sessions only".
    const impersonated = await list(caller, '?impersonated_only=true');
    const [only] = impersonated.body['items'] as AuditEntry[];
    expect(impersonated.body['items']).toHaveLength(1);
    expect(only?.impersonation?.user_id).toBe(encodePublicId('usr', support));
    expect(only?.impersonation?.support_access_grant_id).not.toBeNull();
    const searched = await list(caller, '?search=1001');
    expect((searched.body['items'] as AuditEntry[]).map((e) => e.resource.display)).toEqual([
      'Order #1001',
    ]);
    for (const filter of ['store_ids=nope', 'ip=10.0.0', 'support_access_grant_id=nope']) {
      expect((await list(caller, `?${filter}`)).status).toBe(422);
    }
    expect((await list(caller, '?ip=2001:db8::1')).status).toBe(200);
  });

  it('pages with signed cursors and returns the full diff from audit_log.get', async () => {
    const { caller, organizationId } = await newOrganization('Audit Page Co');
    await write(
      organizationId,
      Array.from({ length: 5 }, (_, i) => entry(organizationId, { requestId: `r${String(i)}` })),
    );
    const first = await list(caller, '?first=2&operations=product.update');
    const items = first.body['items'] as AuditEntry[];
    expect(items).toHaveLength(2);
    expect(items[0]?.changes).toBeNull();
    const info = first.body['page_info'] as { has_next_page: boolean; end_cursor: string };
    expect(info.has_next_page).toBe(true);
    const second = await list(
      caller,
      `?first=10&operations=product.update&after=${encodeURIComponent(info.end_cursor)}`,
    );
    const rest = second.body['items'] as AuditEntry[];
    expect(rest).toHaveLength(3);
    expect(new Set([...items, ...rest].map((e) => e.id)).size).toBe(5);

    const one = await call(`/audit-log/${items[0]?.id ?? ''}`, caller);
    expect(one.status).toBe(200);
    expect((one.body as unknown as AuditEntry).changes).toEqual({
      title: { old: 'Shirt', new: 'Linen Shirt' },
    });
  });

  it('needs org.audit_log:read', async () => {
    const { caller } = await newOrganization('Audit Denied Co');
    const denied = await list({ ...caller, permissions: ['org.settings:read'] });
    expect(denied.status).toBe(403);
  });
});

describe('retention (AC-F02-31, BR-F02-93)', () => {
  it('rejects ranges beyond the plan retention and purges older entries daily', async () => {
    const { caller, organizationId } = await newOrganization('Retention Co');
    const sixtyDaysAgo = new Date(Date.now() - 60 * 86_400_000);
    await ensureAuditPartitions(0, sixtyDaysAgo);
    await write(organizationId, [entry(organizationId, { operation: 'old.thing' })], sixtyDaysAgo);
    await write(organizationId, [entry(organizationId, { operation: 'new.thing' })]);

    retentionDays = 30;
    try {
      const beyond = await list(caller, `?from=${sixtyDaysAgo.toISOString()}`);
      expect(beyond.status).toBe(422);
      expect(JSON.stringify(beyond.body)).toContain('beyond_retention');
      // Without a range the list is clamped to the retention.
      const clamped = await list(caller, '?operations=old.,new.');
      expect((clamped.body['items'] as AuditEntry[]).map((e) => e.operation)).toEqual([
        'new.thing',
      ]);

      const result = await purgeAuditLog(() => 30);
      expect(result.deleted).toBeGreaterThanOrEqual(1);
      const left = await runInScope({ kind: 'organization', organizationId }, () =>
        db.execute<{ operation: string }>(
          sql`select operation from audit_log_entry where operation like '%.thing'`,
        ),
      );
      expect(left.rows.map((r) => r.operation)).toEqual(['new.thing']);
    } finally {
      retentionDays = 365;
    }
  });
});

describe('integrity (BR-F02-92)', () => {
  it('verifies a month, and names the entry where the chain breaks', async () => {
    const { caller, organizationId } = await newOrganization('Integrity Co');
    await write(
      organizationId,
      [1, 2, 3, 4].map((i) => entry(organizationId, { requestId: `i${String(i)}` })),
    );
    const month = new Date().toISOString().slice(0, 7);
    const ok = await call('/audit-log/verify-integrity', caller, 'POST', { month });
    expect(ok.body).toMatchObject({ ok: true, first_bad_id: null });

    const doomed = await runInScope({ kind: 'organization', organizationId }, async () => {
      const rows = await db.execute<{ id: string }>(
        sql`select id from audit_log_entry where request_id = 'i2'`,
      );
      await db.execute(sql`delete from audit_log_entry where request_id = 'i2'`);
      return rows.rows[0]?.id;
    });
    expect(doomed).toBeDefined();
    const broken = await call('/audit-log/verify-integrity', caller, 'POST', { month });
    expect(broken.body['ok']).toBe(false);
    expect(decodePublicId('aud', broken.body['first_bad_id'] as string)).toBeDefined();

    const job = await verifyAuditChains();
    expect(job.broken.some((b) => b.organizationId === organizationId)).toBe(true);
  });
});

describe('audit_log.export (BR-F02-95)', () => {
  it('queues, writes a CSV, emails a 24 h link, emits the event and audits the export itself', async () => {
    const { caller, user, organizationId } = await newOrganization('Export Co');
    await write(organizationId, [
      entry(organizationId, { resource: { type: 'product', id: newId(), display: '=SUM(A1)' } }),
      entry(organizationId, { operation: 'order.refund' }),
    ]);
    const requested = await call(
      '/audit-log/export',
      { ...caller, permissions: ['org.audit_log:export'] },
      'POST',
      {
        format: 'csv',
        operations: ['product.', 'order.'],
      },
    );
    expect(requested.status).toBe(202);
    const started = requested.body as unknown as AuditExport;
    expect(started.status).toBe('queued');
    expect(started.download_url).toBeNull();

    expect(await runner.drain()).toBeGreaterThanOrEqual(1);
    const done = await call(`/audit-log/export/${started.export_id}`, {
      ...caller,
      permissions: ['org.audit_log:export'],
    });
    const finished = done.body as unknown as AuditExport;
    expect(finished).toMatchObject({ status: 'completed', row_count: 2 });
    expect(finished.download_url).toMatch(/^memory:\/\/audit-exports\//);
    const hours = (new Date(finished.expires_at as string).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    const key = `audit-exports/${organizationId}/${decodePublicId('aex', started.export_id) as string}.csv`;
    const file = storage.objects.get(key)?.body ?? '';
    expect(file.split('\n')[0]).toContain('operation');
    expect(file).toContain("'=SUM(A1)");
    expect(file.trim().split('\n')).toHaveLength(3);

    const mail = mails.find((m) => m.params['export_id'] === started.export_id);
    expect(mail?.template).toBe('audit_export_ready');
    expect(mail?.params['row_count']).toBe('2');
    expect(mail?.params['download_url']).toBe(finished.download_url);

    const events = await runInScope({ kind: 'organization', organizationId }, () =>
      db.execute<{ data: { export_id: string; row_count: number } }>(
        sql`select data from organization_event where type = 'audit_log.exported'`,
      ),
    );
    expect(events.rows[0]?.data).toMatchObject({ export_id: started.export_id, row_count: 2 });

    // The export request is a sensitive read in the audit log.
    const sensitive = await list(caller, '?categories=sensitive_read');
    const [logged] = sensitive.body['items'] as AuditEntry[];
    expect(logged).toMatchObject({ operation: 'audit_log.export', action: 'export' });
    expect(logged?.actor.id).toBe(encodePublicId('usr', user.id));

    // Only the requester sees it.
    const other = await createUser();
    const stranger = await call(`/audit-log/export/${started.export_id}`, {
      user: other.id,
      org: organizationId,
      permissions: ['org.audit_log:export'],
    });
    expect(stranger.status).toBe(404);

    // The link and file expire after 24 h.
    const later = new AuditExportRunner({
      storage,
      mailer,
      retention: new FixedRetention(),
      now: () => new Date(Date.now() + 25 * 3_600_000),
    });
    expect(await later.deleteExpired()).toBeGreaterThanOrEqual(1);
    expect(storage.objects.has(key)).toBe(false);
  });

  it('writes JSONL, is refused over the row limit and without the plan feature', async () => {
    const { caller, organizationId } = await newOrganization('Export Limits Co');
    await write(
      organizationId,
      Array.from({ length: 3 }, () => entry(organizationId)),
    );
    const exporter = { ...caller, permissions: ['org.audit_log:export'] };

    const jsonl = await call('/audit-log/export', exporter, 'POST', {
      format: 'jsonl',
      include_changes: true,
      operations: ['product.update'],
    });
    await runner.drain();
    const id = decodePublicId('aex', (jsonl.body as unknown as AuditExport).export_id) as string;
    const lines = (storage.objects.get(`audit-exports/${organizationId}/${id}.jsonl`)?.body ?? '')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AuditEntry);
    expect(lines).toHaveLength(3);
    expect(lines[0]?.changes).toEqual({ title: { old: 'Shirt', new: 'Linen Shirt' } });

    await write(
      organizationId,
      Array.from({ length: 51 }, () => entry(organizationId)),
    );
    const tooMany = await call('/audit-log/export', exporter, 'POST', { format: 'csv' });
    expect(tooMany.status).toBe(422);
    expect(JSON.stringify(tooMany.body)).toContain('TOO_MANY_ROWS');

    exportAllowed = false;
    try {
      const gated = await call('/audit-log/export', exporter, 'POST', { format: 'csv' });
      expect(gated.status).toBe(402);
    } finally {
      exportAllowed = true;
    }
    const noPermission = await call('/audit-log/export', caller, 'POST', { format: 'csv' });
    expect(noPermission.status).toBe(403);
  });

  it('quotes CSV cells and neutralizes formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell(null)).toBe('');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });
});

describe('audit_log.list_for_resource (BR-F02-94)', () => {
  it('reads the history of a review with reviews:read and of a variant with products:read', () => {
    expect(readCodeFor('product_review')).toBe('reviews:read');
    expect(readCodeFor('product_variant')).toBe('products:read');
  });

  it('shows the history to readers of the resource, hides cost fields and other channels', async () => {
    const { user, caller, organizationId } = await newOrganization('History Co');
    const { environmentId } = await runInScope(
      { kind: 'organization', organizationId },
      async () => {
        const storeId = newId();
        const environmentId = newId();
        await db.execute(
          sql`insert into store (id, organization_id, name, slug, default_region_code) values (${storeId}::uuid, ${organizationId}::uuid, 'History shop', 'history-shop', 'eu-central')`,
        );
        await db.execute(sql`insert into environment (id, organization_id, store_id, name, slug, type, region_code, platform_version)
        values (${environmentId}::uuid, ${organizationId}::uuid, ${storeId}::uuid, 'Production', 'production', 'production', 'eu-central', '1.0.0')`);
        return { environmentId };
      },
    );
    const productId = newId();
    const channelA = newId();
    const channelB = newId();
    await write(organizationId, [
      entry(organizationId, {
        environmentId,
        resource: { type: 'product', id: productId, display: 'Shirt' },
        before: { title: 'a', cost_price: '5.00' },
        after: { title: 'b', cost_price: '6.00' },
      }),
      entry(organizationId, {
        environmentId,
        resource: {
          type: 'product_variant',
          id: newId(),
          display: 'Shirt / M',
          parent: { type: 'product', id: productId },
          channelId: channelA,
        },
      }),
      entry(organizationId, {
        environmentId,
        resource: {
          type: 'product_variant',
          id: newId(),
          display: 'Shirt / L',
          parent: { type: 'product', id: productId },
          channelId: channelB,
        },
      }),
      entry(organizationId, {
        environmentId,
        resource: { type: 'product', id: newId(), display: 'Other' },
      }),
    ]);
    const query = `?environment_id=${encodePublicId('env', environmentId)}&resource_type=product&resource_id=${encodePublicId('prd', productId)}`;
    // The Owner (super access) reads every product entry, parent and variants, with cost fields.
    const owner = await call(`/audit-log/resource-history${query}`, {
      ...caller,
      permissions: ['dashboard:read'],
    });
    expect(owner.status).toBe(200);
    const items = owner.body['items'] as AuditEntry[];
    expect(items.map((e) => e.resource.display).sort()).toEqual([
      'Shirt',
      'Shirt / L',
      'Shirt / M',
    ]);
    expect(items.find((e) => e.resource.display === 'Shirt')?.changes).toHaveProperty('cost_price');

    // A member with products:read in one channel and no cost permission.
    const reader = await createUser();
    const memberId = newId();
    await runInScope({ kind: 'organization', organizationId }, async () => {
      await db.insert(schema.organizationMember).values({
        id: memberId,
        organization_id: organizationId,
        user_account_id: reader.id,
        source: 'invitation',
      });
      const roles = await db.select().from(schema.role);
      const base = roles.find((r) => r.key === 'member');
      const catalog = roles.find((r) => r.key === 'catalog_manager');
      const grants: [typeof base, Partial<typeof schema.roleAssignment.$inferInsert>][] = [
        [base, {}],
        [
          catalog,
          { scope_type: 'environment', environment_id: environmentId, channel_ids: [channelA] },
        ],
      ];
      for (const [role, extra] of grants) {
        await db.insert(schema.roleAssignment).values({
          organization_id: organizationId,
          member_id: memberId,
          role_id: role?.id as string,
          scope_type: 'organization',
          ...extra,
        });
      }
    });
    const restricted = await call(`/audit-log/resource-history${query}`, {
      user: reader.id,
      org: organizationId,
      permissions: ['dashboard:read'],
    });
    expect(restricted.status).toBe(200);
    const visible = restricted.body['items'] as AuditEntry[];
    expect(visible.map((e) => e.resource.display).sort()).toEqual(['Shirt', 'Shirt / M']);
    expect(visible.find((e) => e.resource.display === 'Shirt')?.changes).not.toHaveProperty(
      'cost_price',
    );
    expect(user.id).not.toBe(reader.id);

    // No read permission for the resource type: not found, not forbidden.
    const nothing = await call(
      `/audit-log/resource-history?environment_id=${encodePublicId('env', environmentId)}&resource_type=order&resource_id=${encodePublicId('ord', newId())}`,
      { user: reader.id, org: organizationId, permissions: ['dashboard:read'] },
    );
    expect(nothing.status).toBe(404);
  });
});
