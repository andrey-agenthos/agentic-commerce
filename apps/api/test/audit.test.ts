import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DatabaseAuditWriter,
  buildDiff,
  jsonPatch,
  monthWindow,
  verifyChain,
  type AuditEntry,
  type ChainRow,
} from '../src/audit/index.js';

describe('audit diff builder (F02 §8.12)', () => {
  it('records old and new for scalars and skips ignored fields and unchanged values', () => {
    const changes = buildDiff(
      { price_amount: '199.0000', title: 'Shirt', version: 1, updated_at: new Date(0) },
      { price_amount: '179.0000', title: 'Shirt', version: 2, updated_at: new Date(1) },
    );
    expect(changes).toEqual({ price_amount: { old: '199.0000', new: '179.0000' } });
  });

  it('redacts secrets, patches jsonb, diffs arrays and hashes rich text', () => {
    const changes = buildDiff(
      { token: 'a', metadata: { a: 1, b: 2 }, tags: ['x', 'y'], body: 'old text' },
      { token: 'b', metadata: { a: 1, c: 3 }, tags: ['y', 'z'], body: 'new text' },
      {
        secret: ['token'],
        types: { metadata: 'jsonb', tags: 'array', body: 'rich_text' },
      },
    );
    expect(changes?.['token']).toEqual({ redacted: true, changed: true });
    expect(changes?.['metadata']).toEqual({
      patch: [
        { op: 'remove', path: '/b' },
        { op: 'add', path: '/c', value: 3 },
      ],
    });
    expect(changes?.['tags']).toEqual({ added: ['z'], removed: ['x'] });
    expect(changes?.['body']).toMatchObject({ old_excerpt: 'old text', new_excerpt: 'new text' });
    expect(JSON.stringify(changes)).not.toContain('"a"}');
  });

  it('stores the whole state on create and delete, and nothing for no state', () => {
    expect(buildDiff(null, { name: 'Acme', secret_key: 's' }, { secret: ['secret_key'] })).toEqual({
      created: { name: 'Acme', secret_key: { redacted: true } },
    });
    expect(buildDiff({ name: 'Acme' }, null)).toEqual({ deleted: { name: 'Acme' } });
    expect(buildDiff(null, null)).toBeNull();
  });

  it('cuts long values and keeps a diff within 64 KB', () => {
    const long = 'x'.repeat(5000);
    const one = buildDiff({ note: 'a' }, { note: long });
    expect((one?.['note'] as { new: string }).new.length).toBeLessThan(2100);
    const before = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, 'a']));
    const after = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [
        `f${i}`,
        { patch: `${'y'.repeat(1900)}${String(i)}` },
      ]),
    );
    const big = buildDiff(before, after);
    expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThanOrEqual(64 * 1024);
  });

  it('makes RFC 6902 patches with escaped pointers', () => {
    expect(jsonPatch({ 'a/b': 1 }, { 'a/b': 2 })).toEqual([
      { op: 'replace', path: '/a~1b', value: 2 },
    ]);
  });
});

let database: TestDatabase;
beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
});
afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

async function newOrganization(slug: string): Promise<string> {
  const id = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id,
      name: slug,
      slug,
      primary_email: `${slug}@example.com`,
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  return id;
}

const entry = (organizationId: string, overrides: Partial<AuditEntry> = {}): AuditEntry => ({
  operation: 'organization.update',
  action: 'update',
  organizationId,
  resource: { type: 'organization', id: organizationId, display: 'Acme' },
  actor: { type: 'user', id: newId(), display: 'anna@acme.com' },
  before: { name: 'Acme' },
  after: { name: 'Acme Ltd' },
  requestId: 'req_1',
  ip: '203.0.113.7',
  userAgent: 'vitest',
  ...overrides,
});

async function chainOf(organizationId: string): Promise<ChainRow[]> {
  return await runInScope({ kind: 'organization', organizationId }, () =>
    db
      .select()
      .from(schema.auditLogEntry)
      .orderBy(sql`occurred_at asc`),
  );
}

describe('audit write path (F02.10)', () => {
  const writer = new DatabaseAuditWriter();

  it('writes the entry with its diff, actor, request facts and region', async () => {
    const organizationId = await newOrganization('audit-basic');
    await runInScope({ kind: 'organization', organizationId }, () =>
      writer.write(
        entry(organizationId, {
          via: { mcp_session_id: 'mcs_notbase62!', acting_as: { type: 'user', id: 'x' } },
        }),
      ),
    );
    const [row] = await chainOf(organizationId);
    expect(row).toMatchObject({
      organization_id: organizationId,
      region_code: 'eu-central',
      category: 'mutation',
      operation: 'organization.update',
      action: 'update',
      resource_type: 'organization',
      actor_type: 'user',
      actor_display: 'anna@acme.com',
      outcome: 'success',
      changes: { name: { old: 'Acme', new: 'Acme Ltd' } },
      ip: '203.0.113.7',
      request_id: 'req_1',
      hash_prev: null,
    });
    expect(row?.hash.length).toBe(32);
  });

  it('chains entries and the chain verifies; tampering breaks it', async () => {
    const organizationId = await newOrganization('audit-chain');
    await runInScope({ kind: 'organization', organizationId }, async () => {
      for (let i = 0; i < 4; i += 1)
        await writer.write(entry(organizationId, { requestId: `r${i}` }));
    });
    const rows = await chainOf(organizationId);
    expect(rows).toHaveLength(4);
    expect(rows[1]?.hash_prev?.equals(rows[0]?.hash ?? Buffer.alloc(0))).toBe(true);
    expect(verifyChain(rows)).toEqual({ ok: true });

    const tampered = rows.map((row, i) => (i === 1 ? { ...row, operation: 'role.delete' } : row));
    expect(verifyChain(tampered)).toMatchObject({ ok: false, brokenAt: rows[1]?.id });
    expect(verifyChain(rows.filter((_, i) => i !== 1))).toMatchObject({ ok: false });
  });

  it('serializes concurrent writers into one chain', async () => {
    const organizationId = await newOrganization('audit-concurrent');
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        runInScope({ kind: 'organization', organizationId }, () =>
          writer.write(entry(organizationId, { requestId: `c${i}` })),
        ),
      ),
    );
    const rows = await chainOf(organizationId);
    expect(rows).toHaveLength(8);
    expect(verifyChain(rows)).toEqual({ ok: true });
  });

  it('starts a new chain each month', async () => {
    const organizationId = await newOrganization('audit-months');
    const may = new DatabaseAuditWriter(() => new Date('2027-01-15T10:00:00Z'));
    const next = new DatabaseAuditWriter(() => new Date('2027-02-03T10:00:00Z'));
    await runInScope({ kind: 'organization', organizationId }, async () => {
      await may.write(entry(organizationId));
      await next.write(entry(organizationId));
    });
    const rows = await chainOf(organizationId);
    expect(rows.map((row) => row.hash_prev)).toEqual([null, null]);
    expect(monthWindow(rows[1]?.occurred_at ?? new Date(0)).from.toISOString()).toBe(
      '2027-02-01T00:00:00.000Z',
    );
  });

  it('commits with the mutation or not at all (E21)', async () => {
    const organizationId = await newOrganization('audit-rollback');
    await expect(
      runInScope({ kind: 'organization', organizationId }, async () => {
        await writer.write(entry(organizationId));
        throw new Error('the mutation failed');
      }),
    ).rejects.toThrow('the mutation failed');
    expect(await chainOf(organizationId)).toHaveLength(0);

    // A write that itself fails (no such region for a stranger organization) fails the caller.
    const stranger = newId();
    await expect(
      runInScope({ kind: 'organization', organizationId: stranger }, () =>
        writer.write(entry(stranger)),
      ),
    ).rejects.toThrow();
  });

  it('is append-only and isolated per organization', async () => {
    const a = await newOrganization('audit-iso-a');
    const b = await newOrganization('audit-iso-b');
    await runInScope({ kind: 'organization', organizationId: a }, () => writer.write(entry(a)));
    expect(await chainOf(b)).toHaveLength(0);
    const update = await runInScope({ kind: 'organization', organizationId: a }, () =>
      db.execute(sql`update audit_log_entry set operation = 'x'`),
    ).catch((error: unknown) => error as { cause?: { message?: string } });
    expect((update as { cause?: { message?: string } }).cause?.message).toMatch(/append-only/);
    // Another organization's scope neither reads nor deletes them.
    await runInScope({ kind: 'organization', organizationId: b }, () =>
      db.execute(sql`delete from audit_log_entry`),
    );
    expect(await chainOf(a)).toHaveLength(1);
  });
});
