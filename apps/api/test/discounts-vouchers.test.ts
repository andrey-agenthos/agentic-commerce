import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveDiscountDependencies } from '../src/discounts/ports.js';
import { promotionScheduler } from '../src/discounts/scheduler.js';
import { codeBatchJob, parseCsv } from '../src/discounts/voucher-code.handlers.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F13.9 vouchers and codes over the API: CRUD and lifecycle, inline codes, generation (in the
 * request and as a batch job, AC-F13-25, AC-F13-26), CSV import and export, personal codes
 * (AC-F13-27) and the assignment check in evaluation (AC-F13-28), and the voucher scheduler.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let pl: { uuid: string; id: string };
const deps = resolveDiscountDependencies();
const batches = codeBatchJob(deps);

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json, key = admin) =>
  app.call(key, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const unique = (base: string) => `${base}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();

type Voucher = {
  id: string;
  status: string;
  version: number;
  codes_count: number;
  code: string | null;
  channel_listings: { channel_id: string; reward_value: string | null }[];
};
type Batch = {
  id: string;
  status: string;
  requested_count: number;
  created_count: number;
  skipped_count: number;
  errors: { row: number; code: string; error: string }[];
  error: string | null;
};
type Code = { id: string; code: string; state: string; batch_id: string | null };

async function voucher(body: Json = {}): Promise<Voucher> {
  return ok<Voucher>(
    await call('POST', '/voucher', {
      name: uniqueName('Voucher'),
      type: 'entire_order',
      reward_value_type: 'percentage',
      reward_value: '10',
      channel_listings: [{ channel_id: pl.id }],
      ...body,
    }),
    201,
  );
}

const eventsOf = (type: string, subject?: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(
        subject === undefined
          ? sql`${schema.domainEvent.type} = ${type}`
          : sql`${schema.domainEvent.type} = ${type} and ${schema.domainEvent.subject_id} = ${subject}`,
      ),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discount-vouchers' });
  pl = await app.seedChannel('PL', 'PLN');
  admin = await app.seedKey([
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'discounts:delete',
    'discounts:issue_codes',
    'discounts:export_codes',
    'imports:run',
    'checkouts:write',
  ]);
  reader = await app.seedKey(['discounts:read']);
}, 180_000);
afterAll(() => app.stop());

describe('voucher CRUD and lifecycle', () => {
  it('creates with an inline code, updates, activates, pauses, resumes, ends and audits', async () => {
    const code = unique('SPRING');
    const made = await voucher({ code });
    expect(made).toMatchObject({ status: 'draft', codes_count: 1, code });
    expect(made.channel_listings[0]?.channel_id).toBe(pl.id);

    const updated = ok<Voucher>(
      await call('PATCH', `/voucher/${made.id}`, {
        name: 'Spring 10',
        expected_version: made.version,
      }),
    );
    expect(updated.version).toBe(made.version + 1);

    const active = ok<Voucher>(await call('POST', `/voucher/${made.id}/activate`));
    expect(active.status).toBe('active');
    expect(ok<Voucher>(await call('POST', `/voucher/${made.id}/pause`)).status).toBe('paused');
    expect(ok<Voucher>(await call('POST', `/voucher/${made.id}/resume`)).status).toBe('active');
    expect(ok<Voucher>(await call('POST', `/voucher/${made.id}/end`)).status).toBe('ended');

    for (const type of ['voucher.created', 'voucher.activated', 'voucher.started', 'voucher.ended'])
      expect(await eventsOf(type)).not.toHaveLength(0);

    const found = ok<{ items: Voucher[] }>(
      await call('GET', `/voucher?search=${encodeURIComponent(code)}`, undefined, reader),
    );
    expect(found.items.map((item) => item.id)).toEqual([made.id]);

    // The same code again in the environment is UNIQUE with the code in the details.
    const clash = await call('POST', '/voucher', {
      name: uniqueName('Clash'),
      type: 'entire_order',
      code,
    });
    expect(clash.status).toBe(409);
    expect(errorOf(clash)).toMatchObject({ code: 'UNIQUE', details: { code } });

    // A reader cannot write.
    expect((await call('POST', `/voucher/${made.id}/pause`, undefined, reader)).status).toBe(403);

    ok(await call('DELETE', `/voucher/${made.id}`));
    expect((await call('GET', `/voucher/${made.id}`)).status).toBe(404);
  });

  it('refuses activation without a channel listing', async () => {
    const made = await voucher({ channel_listings: [] });
    const result = await call('POST', `/voucher/${made.id}/activate`);
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({ code: 'INVALID', field: 'channel_listings' });
  });

  it('starts and ends vouchers on their window (scheduler)', async () => {
    const made = await voucher({ starts_at: minutes(-1), ends_at: minutes(60) });
    const scheduled = await voucher({ starts_at: minutes(5), ends_at: minutes(10) });
    expect(ok<Voucher>(await call('POST', `/voucher/${scheduled.id}/activate`)).status).toBe(
      'scheduled',
    );
    expect(ok<Voucher>(await call('POST', `/voucher/${made.id}/activate`)).status).toBe('active');
    const scheduler = promotionScheduler(() => new Date(Date.now() + 6 * 60_000));
    await scheduler.tick();
    expect(ok<Voucher>(await call('GET', `/voucher/${scheduled.id}`)).status).toBe('active');
    await promotionScheduler(() => new Date(Date.now() + 11 * 60_000)).tick();
    expect(ok<Voucher>(await call('GET', `/voucher/${scheduled.id}`)).status).toBe('ended');
    expect(ok<Voucher>(await call('GET', `/voucher/${made.id}`)).status).toBe('active');
  });
});

describe('code generation (AC-F13-25, AC-F13-26)', () => {
  it('generates up to 1 000 codes in the request', async () => {
    const made = await voucher();
    const batch = ok<Batch>(
      await call('POST', `/voucher/${made.id}/codes/generate`, {
        quantity: 50,
        prefix: unique('S'),
        length: 8,
      }),
    );
    expect(batch).toMatchObject({ status: 'completed', created_count: 50 });
    const codes = ok<{ items: Code[] }>(
      await call(
        'GET',
        `/voucher/${made.id}/codes?first=100&filter=${encodeURIComponent(JSON.stringify({ state: { eq: 'available' } }))}`,
      ),
    );
    expect(codes.items).toHaveLength(50);
    expect(codes.items[0]?.batch_id).toBe(batch.id);
  });

  it('generates 10 000 unique codes as a batch, emits once and exports them all', async () => {
    const made = await voucher();
    const pending = ok<Batch>(
      await call('POST', `/voucher/${made.id}/codes/generate`, {
        quantity: 10_000,
        pattern: 'BF-####-####',
        charset: 'crockford32',
      }),
    );
    expect(pending.status).toBe('pending');
    await batches.tick();
    const done = ok<Batch>(await call('GET', `/discount-code-batch/${pending.id}`));
    expect(done).toMatchObject({ status: 'completed', created_count: 10_000 });

    const events = (await eventsOf('voucher.codes_created')).filter(
      (event) => (event.data as { batch_id: string | null }).batch_id === pending.id,
    );
    expect(events).toHaveLength(1);
    expect((events[0]?.data as { count: number }).count).toBe(10_000);

    const exported = ok<{ row_count: number; content: string }>(
      await call('POST', `/voucher/${made.id}/codes/export`, {}),
    );
    expect(exported.row_count).toBe(10_000);
    const rows = parseCsv(exported.content).slice(1);
    expect(rows).toHaveLength(10_000);
    const codes = new Set(rows.map((row) => row[0]));
    expect(codes.size).toBe(10_000);
    for (const code of codes)
      expect(code).toMatch(/^BF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  }, 120_000);

  it('refuses a pattern whose random space is too small', async () => {
    const made = await voucher();
    const result = await call('POST', `/voucher/${made.id}/codes/generate`, {
      quantity: 10_000,
      pattern: 'AB-###',
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({
      code: 'CODE_SPACE_TOO_SMALL',
      details: { random_chars: 3, min_random_chars: 4 },
    });
  });
});

describe('import, export and bulk operations', () => {
  it('imports a CSV as a batch, skips duplicates and reports rejected rows', async () => {
    const made = await voucher();
    const existing = unique('TAKEN');
    ok(await call('POST', `/voucher/${made.id}/codes`, { codes: [{ code: existing }] }));
    const good = unique('IMP');
    const csv = [
      'code,max_uses,assigned_email,metadata.campaign',
      `${good},3,Jan.Kowalski+x@gmail.com,spring`,
      'x!,1,,',
      `${existing},,,`,
      `${good},,,`,
    ].join('\n');
    const pending = ok<Batch>(await call('POST', `/voucher/${made.id}/codes/import`, { csv }));
    expect(pending.status).toBe('pending');
    await batches.tick();
    const done = ok<Batch>(await call('GET', `/discount-code-batch/${pending.id}`));
    expect(done.status).toBe('completed');
    expect(done.created_count).toBe(1);
    expect(done.errors.map((error) => [error.row, error.error])).toEqual([
      [3, 'invalid_code_format'],
      [4, 'duplicate_code'],
      [5, 'duplicate_in_file'],
    ]);

    const exported = ok<{ content: string }>(
      await call('POST', `/voucher/${made.id}/codes/export`, { state: ['available'] }),
    );
    expect(exported.content).toContain(`${good},available,0,3,jankowalski@gmail.com`);

    const failing = ok<Batch>(
      await call('POST', `/voucher/${made.id}/codes/import`, {
        csv: `code\n${unique('NEW')}\n${existing}\n`,
        mode: 'fail_on_duplicate',
      }),
    );
    await batches.tick();
    const failed = ok<Batch>(await call('GET', `/discount-code-batch/${failing.id}`));
    expect(failed).toMatchObject({ status: 'failed', error: 'duplicate_code' });
  });

  it('an import by asset fails until uploads are wired (F09/F23 stub)', async () => {
    const made = await voucher();
    const pending = ok<Batch>(
      await call('POST', `/voucher/${made.id}/codes/import`, {
        asset_id: 'ast_2KqX7mQ2nWc9RtYb1KzLpE',
      }),
    );
    const cancelled = ok<Batch>(await call('POST', `/discount-code-batch/${pending.id}/cancel`));
    expect(cancelled.status).toBe('cancelled');
  });

  it('deactivates and deletes codes in bulk; a used code is kept', async () => {
    const made = await voucher();
    const added = ok<{ items: Code[] }>(
      await call('POST', `/voucher/${made.id}/codes`, {
        codes: [{ code: unique('B1') }, { code: unique('B2') }],
      }),
    );
    const [first, second] = added.items as [Code, Code];
    const off = ok<{ count: number }>(
      await call('POST', '/voucher-code/bulk-deactivate', { ids: [first.id] }),
    );
    expect(off.count).toBe(1);
    const state = ok<Code>(await call('PATCH', `/voucher-code/${first.id}`, {}));
    expect(state.state).toBe('inactive');
    await app.inEnvironment(() =>
      db.execute(
        sql`update voucher_code set use_count = 1 where id = ${decodePublicId('vcc', second.id) ?? ''}`,
      ),
    );
    const removed = ok<{ count: number; results: { id: string; ok: boolean }[] }>(
      await call('POST', '/voucher-code/bulk-delete', { ids: [first.id, second.id] }),
    );
    expect(removed.count).toBe(1);
    expect(removed.results).toEqual([
      { id: first.id, ok: true },
      { id: second.id, ok: false, error: { code: 'DEPENDENCY' } },
    ]);
    expect(await eventsOf('voucher.codes_deleted')).not.toHaveLength(0);
  });
});

describe('personal codes (AC-F13-27, AC-F13-28)', () => {
  it('returns the same code for the same issue_reference and emits once', async () => {
    const made = await voucher({ personal_code_settings: { prefix: 'WB-', length: 10 } });
    ok(await call('POST', `/voucher/${made.id}/activate`));
    const reference = unique('jrn');
    const body = { email: 'ana@example.ba', issue_reference: reference };
    type Issued = { code: string; voucher_code_id: string; reused: boolean };
    const first = ok<Issued>(await call('POST', `/voucher/${made.id}/issue-personal-code`, body));
    const second = ok<Issued>(await call('POST', `/voucher/${made.id}/issue-personal-code`, body));
    expect(second.code).toBe(first.code);
    expect(first.code).toMatch(/^WB-[0-9A-HJKMNP-TV-Z]{10}$/);
    const issued = (await eventsOf('voucher.code_issued')).filter(
      (event) => (event.data as { issue_reference: string | null }).issue_reference === reference,
    );
    expect(issued).toHaveLength(1);

    // Without a reference the open code is reused; past max_codes_per_customer the call fails.
    const reused = ok<Issued>(
      await call('POST', `/voucher/${made.id}/issue-personal-code`, { email: 'ana@example.ba' }),
    );
    expect(reused).toMatchObject({ code: first.code, reused: true });
    ok(
      await call('PATCH', `/voucher/${made.id}`, {
        personal_code_settings: { prefix: 'WB-', length: 10, reuse_existing: false },
      }),
    );
    const limited = await call('POST', `/voucher/${made.id}/issue-personal-code`, {
      email: 'ana@example.ba',
    });
    expect(errorOf(limited)?.code, JSON.stringify(limited.body)).toBe(
      'VOUCHER_PERSONAL_CODE_LIMIT',
    );
  });

  it('refuses a personal code entered by another customer', async () => {
    const made = await voucher();
    ok(await call('POST', `/voucher/${made.id}/activate`));
    const issued = ok<{ code: string }>(
      await call('POST', `/voucher/${made.id}/issue-personal-code`, {
        email: 'customer.a@example.ba',
      }),
    );
    const evaluate = async (customer: Json | undefined) =>
      ok<{ voucher_code_states: { status: string; error_code: string | null }[] }>(
        await call('POST', '/discount/evaluate', {
          channel: pl.id,
          lines: [],
          voucher_codes: [issued.code],
          ...(customer ? { customer } : {}),
        }),
      ).voucher_code_states[0];
    expect(await evaluate({ email: 'customer.b@example.ba' })).toMatchObject({
      status: 'invalid',
      error_code: 'VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER',
    });
    expect(await evaluate(undefined)).toMatchObject({ error_code: 'VOUCHER_REQUIRES_LOGIN' });
    expect((await evaluate({ email: 'Customer.A@example.ba' }))?.error_code).not.toBe(
      'VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER',
    );
  });
});
