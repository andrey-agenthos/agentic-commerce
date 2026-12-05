import 'reflect-metadata';
import {
  ApiError,
  assertExpectedVersion,
  createRegistry,
  listInput,
  listOutput,
  resolveList,
  type ResolvedList,
  type SortKey,
} from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import type { Authenticator, EnvironmentResolver, Principal } from '../src/gateway/ports.js';
import {
  boundaryKeys,
  buildPage,
  createCursorCodec,
  keysetWhere,
  orderBy,
  signCursor,
  verifyCursor,
  type CursorQuery,
} from '../src/lists/index.js';

const SECRET = 'a-test-key-of-at-least-32-characters!';
const sortOf = (...keys: Partial<SortKey>[]): SortKey[] =>
  keys.map((key) => ({ field: 'id', direction: 'asc', nulls: 'last', ...key }));
const query = (overrides: Partial<CursorQuery> = {}): CursorQuery => ({
  op: 'widget.list',
  filter: { status: { eq: 'active' } },
  sort: sortOf({ field: 'name' }, { field: 'id' }),
  ...overrides,
});

function failure(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

describe('cursors', () => {
  it('round-trips the boundary keys', () => {
    const cursor = signCursor(query(), ['linen', 'wid_1'], SECRET);
    expect(verifyCursor(cursor, query(), SECRET)).toEqual(['linen', 'wid_1']);
  });

  it('rejects a cursor from another filter, sort, search, channel or operation (AC-F04-15)', () => {
    const cursor = signCursor(query(), ['linen', 'wid_1'], SECRET);
    const other: Partial<CursorQuery>[] = [
      { filter: { status: { eq: 'draft' } } },
      { sort: sortOf({ field: 'name', direction: 'desc' }, { field: 'id' }) },
      { search: 'shirt' },
      { channel: 'pl' },
      { op: 'gadget.list' },
    ];
    for (const change of other) {
      const error = failure(() => verifyCursor(cursor, query(change), SECRET));
      expect(error.items[0]).toMatchObject({ code: 'INVALID_CURSOR', field: 'after' });
      expect(error.status).toBe(400);
    }
  });

  it('ignores key order inside the filter', () => {
    const cursor = signCursor(query({ filter: { a: 1, b: 2 } }), ['x', 'y'], SECRET);
    expect(verifyCursor(cursor, query({ filter: { b: 2, a: 1 } }), SECRET)).toEqual(['x', 'y']);
  });

  it('rejects forged, truncated, garbled and expired cursors', () => {
    const cursor = signCursor(query(), ['linen', 'wid_1'], SECRET);
    const [body = '', mac = ''] = cursor.split('.');
    const forgedBody = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(body, 'base64url').toString()),
        keys: ['zzz', 'x'],
      }),
    ).toString('base64url');
    for (const bad of [`${forgedBody}.${mac}`, body, 'not a cursor', '', `${body}.${mac}.x`]) {
      expect(failure(() => verifyCursor(bad, query(), SECRET)).items[0]?.code).toBe(
        'INVALID_CURSOR',
      );
    }
    expect(
      failure(() => verifyCursor(cursor, query(), 'another-key-of-at-least-32-characters')).items[0]
        ?.code,
    ).toBe('INVALID_CURSOR');
    const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
    expect(failure(() => verifyCursor(cursor, query(), SECRET, later)).items[0]).toMatchObject({
      details: { reason: 'expired' },
    });
  });
});

describe('buildPage', () => {
  const list: Pick<ResolvedList, 'first' | 'sort' | 'after'> = {
    first: 2,
    sort: sortOf({ field: 'name' }, { field: 'id' }),
    after: undefined,
  };
  const codec = createCursorCodec(SECRET);
  const rows = [
    { id: 'a', name: 'ash' },
    { id: 'b', name: 'birch' },
    { id: 'c', name: 'cedar' },
  ];

  it('trims the look-ahead row and signs the boundaries', () => {
    const page = buildPage(rows, list, query({ sort: list.sort }), codec);
    expect(page.items.map((row) => row.id)).toEqual(['a', 'b']);
    expect(page.page_info.has_next_page).toBe(true);
    expect(page.page_info.has_previous_page).toBe(false);
    expect(codec.verify(page.page_info.end_cursor ?? '', query({ sort: list.sort }))).toEqual([
      'birch',
      'b',
    ]);
  });

  it('reports the last page and an empty page', () => {
    const last = buildPage(
      rows.slice(2),
      { ...list, after: 'x' },
      query({ sort: list.sort }),
      codec,
    );
    expect(last.page_info).toMatchObject({ has_next_page: false, has_previous_page: true });
    const empty = buildPage([], list, query({ sort: list.sort }), codec);
    expect(empty.page_info).toEqual({
      has_next_page: false,
      has_previous_page: false,
      start_cursor: null,
      end_cursor: null,
    });
  });

  it('turns dates and missing values into cursor keys', () => {
    expect(
      boundaryKeys(
        { id: 'a', at: new Date('2026-01-02T03:04:05Z') },
        sortOf({ field: 'at' }, { field: 'id' }),
      ),
    ).toEqual(['2026-01-02T03:04:05.000Z', 'a']);
    expect(boundaryKeys({ id: 'a' }, sortOf({ field: 'rank' }, { field: 'id' }))).toEqual([
      null,
      'a',
    ]);
  });
});

let database: TestDatabase;
let app: NestFastifyApplication;

type Row = { id: string; name: string | null; rank: number | null };
const ROWS: Row[] = [];
{
  const names = ['ash', 'birch', null, 'cedar', 'ash', null, 'elm'];
  const ranks = [3, 1, 2, null, 3, 2, null];
  for (let i = 0; i < 24; i += 1) {
    ROWS.push({
      id: `r${String(i).padStart(2, '0')}`,
      name: names[i % names.length] ?? null,
      rank: ranks[(i * 3) % ranks.length] ?? null,
    });
  }
}

const orgId = newId();
const envId = newId();
const COLUMNS = { name: sql`name`, rank: sql`rank`, id: sql`id` };

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, applicationName: 'lists-test' });
});

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('keyset pagination in SQL', () => {
  // Every direction and nulls placement, pages of 5, compared with one full ORDER BY query.
  const directions = ['asc', 'desc'] as const;
  const placements = ['first', 'last'] as const;
  const cases = directions.flatMap((d1) =>
    placements.flatMap((n1) =>
      directions.flatMap((d2) => placements.map((n2) => ({ d1, n1, d2, n2 }))),
    ),
  );

  it.each(cases)('pages through all rows: name $d1/$n1, rank $d2/$n2, then id', async (c) => {
    const sort = sortOf(
      { field: 'name', direction: c.d1, nulls: c.n1 },
      { field: 'rank', direction: c.d2, nulls: c.n2 },
      { field: 'id' },
    );
    const ids = await runInScope(
      { kind: 'environment', organizationId: orgId, environmentId: envId },
      async () => {
        await db.execute(
          sql`create temp table kt (id text primary key, name text, rank int) on commit drop`,
        );
        for (const row of ROWS) {
          await db.execute(sql`insert into kt values (${row.id}, ${row.name}, ${row.rank})`);
        }
        const all = await db.execute<Row>(sql`select * from kt order by ${orderBy(sort, COLUMNS)}`);
        const expected = all.rows.map((row) => row.id);

        const seen: string[] = [];
        let after: (string | number | boolean | null)[] | undefined;
        for (let guard = 0; guard < 20; guard += 1) {
          const where = after ? sql`where ${keysetWhere(sort, after, COLUMNS)}` : sql``;
          const page = await db.execute<Row>(
            sql`select * from kt ${where} order by ${orderBy(sort, COLUMNS)} limit 6`,
          );
          const items = page.rows.slice(0, 5);
          seen.push(...items.map((row) => row.id));
          if (page.rows.length <= 5) break;
          const last = items.at(-1);
          if (!last) break;
          after = boundaryKeys(last, sort);
        }
        return { seen, expected };
      },
    );
    expect(ids.seen).toEqual(ids.expected);
    expect(new Set(ids.seen).size).toBe(ROWS.length);
  });
});

describe('lists through the gateway', () => {
  const admin: Principal = {
    actor: { type: 'api_key', id: newId() },
    organizationId: orgId,
    environmentId: null,
    environmentAccess: 'all',
    permissions: new Set(['widgets:read', 'widgets:write']),
  };
  const authenticator: Authenticator = { authenticate: () => Promise.resolve(admin) };
  const environment = {
    id: envId,
    organizationId: orgId,
    storeId: newId(),
    kind: 'production' as const,
    status: 'active' as const,
  };
  const environments: EnvironmentResolver = {
    byHost: () => Promise.resolve(environment),
    byId: () => Promise.resolve(environment),
  };
  const HOST = 'acme.eu.example.test';
  const auth = { authorization: 'Bearer x', host: HOST };

  const registry = createRegistry();
  const Widget = z.object({ id: z.string(), name: z.string(), version: z.number().int() });
  const widgetList = registry.define({
    name: 'widget.list',
    surface: 'admin',
    kind: 'list',
    title: 'List widgets',
    summary: 'Lists widgets.',
    input: listInput({ status: z.string().optional() }),
    output: listOutput(Widget),
    permissions: ['widgets:read'],
  });
  const widgetUpdate = registry.define({
    name: 'widget.update',
    surface: 'admin',
    kind: 'update',
    title: 'Update widget',
    summary: 'Renames a widget.',
    input: z.object({ id: z.string(), name: z.string() }),
    output: Widget,
    permissions: ['widgets:write'],
  });
  const SPEC = { filters: { status: ['eq', 'in'] }, sortable: ['name'] } as const;
  let storedVersion = 3;

  beforeAll(async () => {
    app = await createApp(
      { logLevel: 'silent', platformDomain: 'example.test', cursorSigningKey: SECRET },
      { registry, authenticator, environments },
    );
    const handlers = app.get(OperationHandlers);
    handlers.implement(widgetList, (input, context) => {
      const list = resolveList(input, SPEC);
      const q: CursorQuery = {
        op: 'widget.list',
        filter: input.filter,
        search: list.search,
        channel: input.channel,
        sort: list.sort,
      };
      if (list.after) context.cursors.verify(list.after, q);
      const rows = [1, 2, 3].map((n) => ({
        id: `w${String(n)}`,
        name: `n${String(n)}`,
        version: n,
      }));
      return Promise.resolve({ ...buildPage(rows, list, q, context.cursors), total_count: 3 });
    });
    handlers.implement(widgetUpdate, (input) => {
      assertExpectedVersion(storedVersion, input.expected_version);
      storedVersion += 1;
      return Promise.resolve({ id: input.id, name: input.name, version: storedVersion });
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(() => {
    // The app is deliberately not closed: closing runs closeDatabase() for every app (gateway.test.ts).
  });

  const get = (url: string) =>
    app.inject({ method: 'GET', url: `/admin/api${url}`, headers: auth });

  it('returns a page with signed cursors and a total', async () => {
    const response = await get('/widget?first=2&include_total=true');
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      items: unknown[];
      page_info: { end_cursor: string };
      total_count: number;
    }>();
    expect(body.items).toHaveLength(2);
    expect(body.total_count).toBe(3);
    expect(body.page_info.end_cursor).toContain('.');
  });

  it('accepts the cursor of the same query and rejects it on another filter (AC-F04-15)', async () => {
    const filter = encodeURIComponent('{"status":{"eq":"active"}}');
    const first = await get(`/widget?first=2&filter=${filter}`);
    const cursor = first.json<{ page_info: { end_cursor: string } }>().page_info.end_cursor;

    const same = await get(`/widget?first=2&filter=${filter}&after=${encodeURIComponent(cursor)}`);
    expect(same.statusCode).toBe(200);

    const other = encodeURIComponent('{"status":{"eq":"draft"}}');
    const mismatch = await get(
      `/widget?first=2&filter=${other}&after=${encodeURIComponent(cursor)}`,
    );
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json<{ errors: { code: string }[] }>().errors[0]?.code).toBe('INVALID_CURSOR');
  });

  it('rejects an undeclared filter field and sort field with a field path', async () => {
    const filter = await get(`/widget?filter=${encodeURIComponent('{"colour":{"eq":"red"}}')}`);
    expect(filter.statusCode).toBe(422);
    expect(filter.json<{ errors: { code: string; field: string }[] }>().errors[0]).toMatchObject({
      code: 'INVALID',
      field: 'filter.colour',
    });
    const sort = await get(`/widget?sort=${encodeURIComponent('[{"field":"colour"}]')}`);
    expect(sort.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('sort[0].field');
  });

  it('rejects a page size above 100', async () => {
    expect((await get('/widget?first=101')).statusCode).toBe(422);
  });

  it('raises CONFLICT with the current version for a stale expected_version (AC-F04-12)', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/admin/api/widget/w1',
      headers: auth,
      payload: { name: 'renamed', expected_version: 2 },
    });
    expect(response.statusCode).toBe(409);
    expect(
      response.json<{ errors: { code: string; details: unknown }[] }>().errors[0],
    ).toMatchObject({
      code: 'CONFLICT',
      details: { current_version: 3 },
    });
  });

  it('takes the version from If-Match and returns the new ETag', async () => {
    const stale = await app.inject({
      method: 'PATCH',
      url: '/admin/api/widget/w1',
      headers: { ...auth, 'if-match': 'W/"2"' },
      payload: { name: 'renamed' },
    });
    expect(stale.statusCode).toBe(409);

    const fresh = await app.inject({
      method: 'PATCH',
      url: '/admin/api/widget/w1',
      headers: { ...auth, 'if-match': 'W/"3"' },
      payload: { name: 'renamed' },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.headers['etag']).toBe('W/"4"');
  });

  it('allows last-write-wins without a version, and refuses disagreeing versions', async () => {
    const lww = await app.inject({
      method: 'PATCH',
      url: '/admin/api/widget/w1',
      headers: auth,
      payload: { name: 'again' },
    });
    expect(lww.statusCode).toBe(200);

    const both = await app.inject({
      method: 'PATCH',
      url: '/admin/api/widget/w1',
      headers: { ...auth, 'if-match': 'W/"5"' },
      payload: { name: 'x', expected_version: 4 },
    });
    expect(both.statusCode).toBe(422);
    expect(both.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('If-Match');

    const bad = await app.inject({
      method: 'PATCH',
      url: '/admin/api/widget/w1',
      headers: { ...auth, 'if-match': 'banana' },
      payload: { name: 'x' },
    });
    expect(bad.json<{ errors: { code: string }[] }>().errors[0]?.code).toBe('INVALID_FORMAT');
  });
});
