import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ApiError,
  assertExpectedVersion,
  defineOperation,
  listInput,
  listOutput,
  parseIfMatch,
  resolveList,
  resolveSort,
  versionEtag,
} from '../src/index.js';

function failure(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

const spec = {
  filters: { status: ['eq', 'in'] },
  sortable: ['created_at', 'name'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
} as const;

describe('listInput', () => {
  it('defaults and bounds the page size (max 100)', () => {
    const schema = listInput();
    expect(schema.parse({}).first).toBe(50);
    expect(schema.parse({ first: '25' }).first).toBe(25);
    expect(schema.safeParse({ first: 101 }).success).toBe(false);
    expect(schema.safeParse({ first: 0 }).success).toBe(false);
  });

  it('reads include_total from a query string', () => {
    expect(listInput().parse({ include_total: 'true' }).include_total).toBe(true);
    expect(listInput().parse({}).include_total).toBe(false);
  });

  it('adds module fields', () => {
    expect(listInput({ status: z.string().optional() }).parse({ status: 'active' }).status).toBe(
      'active',
    );
  });

  it('lets a list operation be defined and documented', () => {
    const operation = defineOperation({
      name: 'widget.list',
      surface: 'admin',
      kind: 'list',
      title: 'List widgets',
      summary: 'Lists widgets.',
      input: listInput(),
      output: listOutput(z.object({ id: z.string() })),
      permissions: ['widgets:read'],
    });
    expect(operation.http).toMatchObject({ method: 'GET', path: '/widget' });
  });
});

describe('resolveSort', () => {
  it('uses the default and always ends with the id tiebreaker', () => {
    expect(resolveSort(undefined, spec).map((k) => k.field)).toEqual(['created_at', 'id']);
    expect(resolveSort([{ field: 'name' }], spec)).toEqual([
      { field: 'name', direction: 'asc', nulls: 'last' },
      { field: 'id', direction: 'asc', nulls: 'last' },
    ]);
  });

  it('reads JSON text from a query string', () => {
    const keys = resolveSort('[{"field":"name","direction":"desc","nulls":"first"}]', spec);
    expect(keys[0]).toEqual({ field: 'name', direction: 'desc', nulls: 'first' });
  });

  it('rejects an undeclared or repeated field and bad JSON', () => {
    expect(failure(() => resolveSort([{ field: 'colour' }], spec)).items[0]).toMatchObject({
      code: 'INVALID',
      field: 'sort[0].field',
    });
    expect(
      failure(() => resolveSort([{ field: 'name' }, { field: 'name' }], spec)).items[0],
    ).toMatchObject({ details: { reason: 'repeated_sort_field' } });
    expect(failure(() => resolveSort('{oops', spec)).items[0]).toMatchObject({
      code: 'INVALID_FORMAT',
      field: 'sort',
    });
    expect(failure(() => resolveSort('[1]', spec)).items[0]?.code).toBe('INVALID');
  });
});

describe('resolveList', () => {
  it('validates the filter against the declared fields plus the universal ones', () => {
    const resolved = resolveList(
      {
        first: 10,
        filter: { and: [{ status: { in: ['a'] } }, { updated_at: { gte: '2026-01-01' } }] },
      },
      spec,
    );
    expect(resolved.filter?.kind).toBe('and');
    expect(resolved.first).toBe(10);
    expect(resolveList({ first: 10, filter: '{"id":{"in":["prd_1"]}}' }, spec).filter?.kind).toBe(
      'compare',
    );
    expect(
      failure(() => resolveList({ first: 10, filter: { colour: { eq: 'x' } } }, spec)).items[0],
    ).toMatchObject({
      field: 'filter.colour',
    });
    expect(failure(() => resolveList({ first: 10, filter: '{x' }, spec)).items[0]).toMatchObject({
      code: 'INVALID_FORMAT',
      field: 'filter',
    });
  });
});

describe('optimistic locking', () => {
  it('reads If-Match in its three forms', () => {
    expect(parseIfMatch('W/"3"')).toBe(3);
    expect(parseIfMatch('"3"')).toBe(3);
    expect(parseIfMatch('3')).toBe(3);
    expect(parseIfMatch(undefined)).toBeUndefined();
    expect(parseIfMatch('*')).toBeUndefined();
    expect(failure(() => parseIfMatch('abc')).items[0]).toMatchObject({
      code: 'INVALID_FORMAT',
      field: 'If-Match',
    });
    expect(() => parseIfMatch('0')).toThrow(ApiError);
  });

  it('raises CONFLICT with the current version (AC-F04-12)', () => {
    const error = failure(() => {
      assertExpectedVersion(3, 2);
    });
    expect(error.status).toBe(409);
    expect(error.items[0]).toMatchObject({ code: 'CONFLICT', details: { current_version: 3 } });
    expect(() => {
      assertExpectedVersion(3, 3);
    }).not.toThrow();
    expect(() => {
      assertExpectedVersion(3, undefined);
    }).not.toThrow();
    expect(versionEtag(3)).toBe('W/"3"');
  });

  it('adds expected_version to the input of an update operation', () => {
    const update = defineOperation({
      name: 'widget.update',
      surface: 'admin',
      kind: 'update',
      title: 'Update widget',
      summary: 'Updates a widget.',
      input: z.object({ id: z.string(), name: z.string().optional() }),
      output: z.object({ id: z.string() }),
      permissions: ['widgets:write'],
    });
    expect(Object.keys(update.input.shape)).toContain('expected_version');
    const read = defineOperation({
      name: 'widget.get',
      surface: 'admin',
      kind: 'get',
      title: 'Get widget',
      summary: 'Reads a widget.',
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string() }),
      permissions: ['widgets:read'],
    });
    expect(Object.keys(read.input.shape)).not.toContain('expected_version');
  });
});
