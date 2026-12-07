import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  resolveList,
  type ImageTransformPreset,
  type imageTransformPresetCreate,
  type imageTransformPresetDelete,
  type imageTransformPresetGet,
  type imageTransformPresetList,
  type imageTransformPresetUpdate,
  type ListSpec,
} from '@commerce/contracts';
import { afterCommit, and, db, eq, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { presetParams, type PresetParamsJson } from '@commerce/media';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy } from '../lists/index.js';
import { actorOf, auditWrite } from './assets.js';
import { asApiError, findPreset, presetId, type PresetRow } from './delivery.js';
import { mediaError } from './folders.js';
import type { MediaDependencies } from './ports.js';

const PRESET_LIST: ListSpec = {
  sortable: ['sort', 'name', 'slug'],
  defaultSort: [{ field: 'sort' }, { field: 'name' }],
};
const COLUMNS = { id: sql`p.id`, sort: sql`p.sort`, name: sql`lower(p.name)`, slug: sql`p.slug` };

export function presentPreset(row: PresetRow): ImageTransformPreset {
  return {
    id: presetId(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    params: row.params,
    allow_overrides: row.allow_overrides,
    srcset_widths: row.srcset_widths,
    pregenerate: row.pregenerate,
    applies_to: row.applies_to as ImageTransformPreset['applies_to'],
    is_system: row.is_system,
    sort: row.sort,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    version: row.version,
    metadata: row.metadata,
  };
}

const auditOf = (row: PresetRow) => ({
  name: row.name,
  slug: row.slug,
  params: row.params,
  allow_overrides: row.allow_overrides,
  srcset_widths: row.srcset_widths,
  pregenerate: row.pregenerate,
  applies_to: row.applies_to,
});

/** Throws `TRANSFORM_PARAM_INVALID` unless the stored params parse through the delivery grammar. */
function checkParams(params: PresetParamsJson): void {
  try {
    presetParams(params);
  } catch (error) {
    throw asApiError(error);
  }
}

/** §5.9: at most ten presets pre-generate renditions per environment. */
async function assertPregenerateRoom(excluding?: string): Promise<void> {
  const rows = await db
    .select({ id: schema.imageTransformPreset.id })
    .from(schema.imageTransformPreset)
    .where(eq(schema.imageTransformPreset.pregenerate, true));
  const count = rows.filter((row) => row.id !== excluding).length;
  if (count >= schema.MAX_PREGENERATED_PRESETS) {
    throw mediaError('PRESET_PREGENERATE_LIMIT', 'pregenerate');
  }
}

export function presetHandlers(audit: AuditWriter, deps: MediaDependencies) {
  async function emit(
    type:
      | 'image_transform_preset.created'
      | 'image_transform_preset.updated'
      | 'image_transform_preset.deleted',
    row: PresetRow,
    context: OperationContext,
    changes?: Record<string, [unknown, unknown]>,
  ) {
    await emitEvent({
      type,
      subject: { id: row.id },
      data: presentPreset(row),
      ...(changes ? { changes } : {}),
      actor: actorOf(context),
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
  }

  /** A failed purge must not undo the saved change; the cache entries expire with their key anyway. */
  const purge = (id: string): Promise<void> =>
    deps.cdn.purge([presetId(id)]).catch(() => undefined);

  async function require(ref: string, lock = false): Promise<PresetRow> {
    const uuid = decodePublicId('itp', ref);
    const rows =
      uuid === undefined
        ? []
        : await db
            .select()
            .from(schema.imageTransformPreset)
            .where(eq(schema.imageTransformPreset.id, uuid))
            .limit(1)
            .for(lock ? 'update' : 'share');
    const row = rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    return row;
  }

  async function slugTaken(slug: string, excluding?: string): Promise<boolean> {
    const rows = await db
      .select({ id: schema.imageTransformPreset.id })
      .from(schema.imageTransformPreset)
      .where(eq(schema.imageTransformPreset.slug, slug))
      .limit(1);
    return rows[0] !== undefined && rows[0].id !== excluding;
  }

  return {
    list: (async (input, context) => {
      const list = resolveList(input, PRESET_LIST);
      const cursorQuery = {
        op: 'image_transform_preset.list',
        filter: undefined,
        search: list.search,
        sort: list.sort,
      } as never;
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const sortSelect = sql.join(
        list.sort.map(
          (key) =>
            sql`${COLUMNS[key.field as keyof typeof COLUMNS]} as ${sql.identifier(key.field)}`,
        ),
        sql`, `,
      );
      const found = await db.execute<{ id: string }>(sql`
        select ${sortSelect} from image_transform_preset p
         where ${list.search ? sql`(p.name ilike ${`%${list.search}%`} or p.slug ilike ${`%${list.search}%`})` : sql`true`}
           and ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = new Set(page.items.map((row) => row.id));
      const rows = ids.size === 0 ? [] : await db.select().from(schema.imageTransformPreset);
      const byId = new Map(rows.filter((row) => ids.has(row.id)).map((row) => [row.id, row]));
      return {
        items: page.items.flatMap((item) => {
          const row = byId.get(item.id);
          return row ? [presentPreset(row)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof imageTransformPresetList>,

    get: (async (input) => {
      const row = await findPreset(input.id);
      if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      return presentPreset(row);
    }) satisfies OperationHandler<typeof imageTransformPresetGet>,

    create: (async (input, context) => {
      checkParams(input.params);
      if (await slugTaken(input.slug)) throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      if (input.pregenerate === true) await assertPregenerateRoom();
      const actor = context.principal.actor;
      const [row] = await db
        .insert(schema.imageTransformPreset)
        .values({
          name: input.name,
          slug: input.slug,
          description: input.description ?? null,
          params: input.params,
          ...(input.allow_overrides ? { allow_overrides: input.allow_overrides } : {}),
          srcset_widths: input.srcset_widths ?? null,
          pregenerate: input.pregenerate ?? false,
          ...(input.applies_to ? { applies_to: input.applies_to } : {}),
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await emit('image_transform_preset.created', row, context);
      await auditWrite(audit, context, {
        operation: 'image_transform_preset.create',
        action: 'create',
        resource: { type: 'image_transform_preset', id: row.id, display: row.slug },
        before: null,
        after: auditOf(row),
      });
      return presentPreset(row);
    }) satisfies OperationHandler<typeof imageTransformPresetCreate>,

    update: (async (input, context) => {
      const current = await require(input.id, true);
      assertExpectedVersion(current.version, input.expected_version);
      if (input.slug !== undefined && input.slug !== current.slug) {
        if (current.is_system) throw mediaError('SYSTEM_PRESET_READONLY', 'slug');
        if (await slugTaken(input.slug, current.id)) {
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        }
      }
      if (input.params !== undefined) checkParams(input.params);
      if (input.pregenerate === true && !current.pregenerate)
        await assertPregenerateRoom(current.id);

      const delta: Record<string, [unknown, unknown]> = {};
      const patch: Partial<typeof schema.imageTransformPreset.$inferInsert> = {};
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const set = <K extends keyof PresetRow>(key: K, value: PresetRow[K] | undefined) => {
        if (value === undefined || same(value, current[key])) return;
        (patch as Record<string, unknown>)[key] = value;
        delta[key] = [current[key], value];
      };
      set('name', input.name);
      set('slug', input.slug);
      set('description', input.description);
      set('params', input.params);
      set('allow_overrides', input.allow_overrides);
      set('srcset_widths', input.srcset_widths);
      set('pregenerate', input.pregenerate);
      set('applies_to', input.applies_to);
      set('sort', input.sort);
      if (Object.keys(delta).length === 0) return presentPreset(current);

      const actor = context.principal.actor;
      const [row] = await db
        .update(schema.imageTransformPreset)
        .set({
          ...patch,
          version: sql`${schema.imageTransformPreset.version} + 1`,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(eq(schema.imageTransformPreset.id, current.id))
        .returning();
      if (!row) throw new ApiError({ code: 'NOT_FOUND' });
      // Params, widths and overrides change what the URL renders: the CDN entries tagged
      // `itp_<id>` must go (AC-F09-34) and the pre-generated renditions are made again.
      const rendersDifferently = [
        'params',
        'slug',
        'srcset_widths',
        'allow_overrides',
        'applies_to',
      ].some((key) => key in delta);
      if (rendersDifferently) {
        // §8.5.4: the CDN entries tagged with the preset go within 60 seconds (AC-F09-34).
        afterCommit(() => purge(row.id));
        await db
          .update(schema.assetRendition)
          .set({ status: 'pending', attempts: 0 })
          .where(
            and(
              eq(schema.assetRendition.preset_id, row.id),
              eq(schema.assetRendition.role, 'image_preset'),
            ),
          );
      }
      await emit('image_transform_preset.updated', row, context, delta);
      await auditWrite(audit, context, {
        operation: 'image_transform_preset.update',
        action: 'update',
        resource: { type: 'image_transform_preset', id: row.id, display: row.slug },
        before: auditOf(current),
        after: auditOf(row),
      });
      return presentPreset(row);
    }) satisfies OperationHandler<typeof imageTransformPresetUpdate>,

    delete: (async (input, context) => {
      const current = await require(input.id, true);
      if (current.is_system) throw mediaError('SYSTEM_PRESET_READONLY', 'id');
      await db
        .delete(schema.imageTransformPreset)
        .where(eq(schema.imageTransformPreset.id, current.id));
      afterCommit(() => purge(current.id));
      await emit('image_transform_preset.deleted', current, context);
      await auditWrite(audit, context, {
        operation: 'image_transform_preset.delete',
        action: 'delete',
        resource: { type: 'image_transform_preset', id: current.id, display: current.slug },
        before: auditOf(current),
        after: null,
      });
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof imageTransformPresetDelete>,
  };
}
