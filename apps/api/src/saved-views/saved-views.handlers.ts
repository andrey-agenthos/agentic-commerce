import {
  ApiError,
  PREFERENCE_MAX_KEYS,
  PREFERENCE_MAX_VALUE_BYTES,
  SAVED_VIEW_LIMIT,
  SAVED_VIEW_RESOURCES,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  matchesKeyPattern,
  preferenceSchema,
  type SavedView,
  type SavedViewResource,
  type navRecordVisit,
  type savedViewCreate,
  type savedViewDelete,
  type savedViewDuplicate,
  type savedViewGet,
  type savedViewList,
  type savedViewReorder,
  type savedViewSetDefault,
  type savedViewUpdate,
  type userPreferenceDelete,
  type userPreferenceGet,
  type userPreferenceSet,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';

type Row = typeof schema.savedView.$inferSelect;
export type SavedViewsDependencies = { audit: AuditWriter };

const MANAGE = 'dashboard:manage_shared_views';

const MESSAGES = {
  SYSTEM_VIEW_IMMUTABLE: ['System views cannot be changed or deleted.', 409],
  PREFERENCE_KEY_UNKNOWN: ['The preference key is not in the catalog.', 422],
  PREFERENCE_SCOPE_INVALID: ['This preference is not stored per environment.', 422],
} as const;

function domainError(code: keyof typeof MESSAGES, field?: string): ApiError {
  const [message, status] = MESSAGES[code];
  return new ApiError(
    { code, ...(field === undefined ? {} : { field }), message, messageKey: `errors.${code}` },
    { status },
  );
}

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function selfOf(context: OperationContext): string {
  const { type, id } = context.principal.actor;
  if (type !== 'user' || !id) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'staff_user_required' } });
  }
  return id;
}

function isUnique(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.code === '23505' || e.cause?.code === '23505';
}

/** The roles the user holds that apply to this environment (organization, store or environment scope). */
async function rolesOf(userId: string, context: OperationContext): Promise<Set<string>> {
  const environment = environmentOf(context);
  const rows = await db.execute<{ role_id: string }>(sql`
    select distinct ra.role_id from role_assignment ra
    join organization_member m on m.id = ra.member_id
    where m.user_account_id = ${userId}::uuid
      and (ra.expires_at is null or ra.expires_at > now())
      and (ra.scope_type = 'organization'
        or (ra.scope_type = 'store' and ra.store_id = ${environment.storeId}::uuid)
        or (ra.scope_type = 'environment' and ra.environment_id = ${environment.id}::uuid))`);
  return new Set(rows.rows.map((row) => row.role_id));
}

export function savedViewsHandlers(deps: SavedViewsDependencies) {
  /** The list's own read permission opens its views (F25 §9.2). */
  function requireList(resource: SavedViewResource, context: OperationContext): void {
    const required = SAVED_VIEW_RESOURCES[resource];
    if (!context.principal.permissions.has(required)) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [required] } });
    }
  }

  const canManage = (context: OperationContext) => context.principal.permissions.has(MANAGE);

  function visibleTo(row: Row, userId: string, roles: Set<string>, manager: boolean): boolean {
    if (row.is_system || row.owner_user_id === userId) return true;
    if (row.visibility !== 'shared') return false;
    return (
      manager ||
      row.shared_role_ids.length === 0 ||
      row.shared_role_ids.some((role) => roles.has(role))
    );
  }

  function editable(row: Row, userId: string, manager: boolean): boolean {
    if (row.is_system) return false;
    return row.visibility === 'shared' ? manager : row.owner_user_id === userId;
  }

  function present(row: Row, userId: string, manager: boolean): SavedView {
    return {
      id: encodePublicId('svw', row.id),
      resource_key: row.resource_key as SavedViewResource,
      name: row.name,
      description: row.description,
      owner_user_id: row.owner_user_id ? encodePublicId('usr', row.owner_user_id) : null,
      visibility: row.visibility,
      shared_role_ids: row.shared_role_ids.map((id) => encodePublicId('rol', id)),
      is_system: row.is_system,
      definition: row.definition as SavedView['definition'],
      definition_schema_version: row.definition_schema_version,
      icon: row.icon,
      color: row.color,
      sort_order: row.sort_order,
      can_edit: editable(row, userId, manager),
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  }

  async function load(id: string, context: OperationContext): Promise<Row> {
    const uuid = decodePublicId('svw', id);
    const row = uuid
      ? (
          await db
            .select()
            .from(schema.savedView)
            .where(sql`${schema.savedView.id} = ${uuid}::uuid`)
        )[0]
      : undefined;
    const userId = selfOf(context);
    if (!row || !visibleTo(row, userId, await rolesOf(userId, context), canManage(context))) {
      throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    }
    requireList(row.resource_key as SavedViewResource, context);
    return row;
  }

  function roleUuids(ids: readonly string[] | undefined): string[] {
    return (ids ?? []).map((id, index) => {
      const uuid = decodePublicId('rol', id);
      if (!uuid) {
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: `shared_role_ids.${String(index)}`,
        });
      }
      return uuid;
    });
  }

  async function record(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    row: Row,
    before: Row | null,
  ): Promise<void> {
    const environment = environmentOf(context);
    // Private views keep their definition out of the audit trail (F25 §10).
    const strip = (value: Row | null) =>
      value === null
        ? null
        : ({
            name: value.name,
            visibility: value.visibility,
            resource_key: value.resource_key,
            ...(value.visibility === 'shared' ? { definition: value.definition } : {}),
          } as Record<string, unknown>);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'saved_view', id: row.id, display: row.name },
      actor: context.principal.actor,
      before: strip(before),
      after: action === 'delete' ? null : strip(row),
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  async function countFor(resource: string, visibility: 'private' | 'shared', userId: string) {
    const owner = visibility === 'private' ? sql` and owner_user_id = ${userId}::uuid` : sql``;
    const result = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from saved_view where resource_key = ${resource} and visibility = ${visibility} and not is_system${owner}`,
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  async function insert(
    input: {
      resource_key: SavedViewResource;
      visibility: 'private' | 'shared';
      shared_role_ids?: string[] | undefined;
      definition: SavedView['definition'];
      name: string;
      description?: string | null | undefined;
      icon?: string | null | undefined;
      color?: string | null | undefined;
    },
    context: OperationContext,
  ): Promise<Row> {
    const environment = environmentOf(context);
    const userId = selfOf(context);
    requireList(input.resource_key, context);
    if (input.visibility === 'shared' && !canManage(context)) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [MANAGE] } });
    }
    if ((await countFor(input.resource_key, input.visibility, userId)) >= SAVED_VIEW_LIMIT) {
      throw new ApiError({ code: 'PLAN_LIMIT_EXCEEDED', details: { limit: SAVED_VIEW_LIMIT } });
    }
    const sharedRoles = input.visibility === 'shared' ? roleUuids(input.shared_role_ids) : [];
    try {
      const created = (
        await db
          .insert(schema.savedView)
          .values({
            environment_id: environment.id,
            resource_key: input.resource_key,
            name: input.name,
            description: input.description ?? null,
            owner_user_id: userId,
            visibility: input.visibility,
            shared_role_ids: sharedRoles,
            definition: input.definition,
            icon: input.icon ?? null,
            color: input.color ?? null,
            created_by_type: 'user',
            created_by_id: userId,
            updated_by_type: 'user',
            updated_by_id: userId,
          })
          .returning()
      )[0] as Row;
      await record(context, 'saved_view.create', 'create', created, null);
      return created;
    } catch (error) {
      if (isUnique(error)) throw new ApiError({ code: 'UNIQUE', field: 'name' });
      throw error;
    }
  }

  async function preferenceValue(userId: string, key: string): Promise<unknown> {
    const row = (
      await db.execute<{ value: unknown }>(
        sql`select value from user_preference where user_id = ${userId}::uuid and key = ${key}`,
      )
    ).rows[0];
    return row?.value;
  }

  async function writePreference(
    environmentId: string,
    userId: string,
    key: string,
    value: unknown,
  ): Promise<void> {
    await db
      .insert(schema.userPreference)
      .values({ environment_id: environmentId, user_id: userId, key, value })
      .onConflictDoUpdate({
        target: [
          schema.userPreference.environment_id,
          schema.userPreference.user_id,
          schema.userPreference.key,
        ],
        set: { value, updated_at: new Date() },
      });
  }

  const list: OperationHandler<typeof savedViewList> = async (input, context) => {
    const userId = selfOf(context);
    requireList(input.resource_key, context);
    const [rows, roles, preference] = await Promise.all([
      db
        .select()
        .from(schema.savedView)
        .where(sql`${schema.savedView.resource_key} = ${input.resource_key}`),
      rolesOf(userId, context),
      preferenceValue(userId, `lists.${input.resource_key}`),
    ]);
    const manager = canManage(context);
    const visible = rows
      .filter((row) => visibleTo(row, userId, roles, manager))
      .filter((row) => input.include_system || !row.is_system)
      .sort((a, b) => {
        const group = (row: Row) => (row.is_system ? 0 : row.visibility === 'shared' ? 1 : 2);
        return group(a) - group(b) || a.sort_order - b.sort_order || a.name.localeCompare(b.name);
      });
    const wanted = (preference as { default_view_id?: string | null } | undefined)?.default_view_id;
    const defaultId =
      wanted && visible.some((row) => encodePublicId('svw', row.id) === wanted) ? wanted : null;
    return {
      items: visible.map((row) => present(row, userId, manager)),
      default_view_id: defaultId,
    };
  };

  const get: OperationHandler<typeof savedViewGet> = async (input, context) =>
    present(await load(input.id, context), selfOf(context), canManage(context));

  const create: OperationHandler<typeof savedViewCreate> = async (input, context) =>
    present(await insert(input, context), selfOf(context), canManage(context));

  const update: OperationHandler<typeof savedViewUpdate> = async (input, context) => {
    const userId = selfOf(context);
    const manager = canManage(context);
    const before = await load(input.id, context);
    if (before.is_system) throw domainError('SYSTEM_VIEW_IMMUTABLE');
    if (!editable(before, userId, manager)) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [MANAGE] } });
    }
    assertExpectedVersion(before.version, input.expected_version);
    const visibility = input.visibility ?? before.visibility;
    if (visibility === 'shared' && !manager) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [MANAGE] } });
    }
    try {
      const updated = (
        await db
          .update(schema.savedView)
          .set({
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.icon === undefined ? {} : { icon: input.icon }),
            ...(input.color === undefined ? {} : { color: input.color }),
            ...(input.definition === undefined ? {} : { definition: input.definition }),
            visibility,
            ...(input.shared_role_ids === undefined && visibility === before.visibility
              ? {}
              : {
                  shared_role_ids:
                    visibility === 'shared' ? roleUuids(input.shared_role_ids ?? []) : [],
                }),
            version: before.version + 1,
            updated_by_type: 'user',
            updated_by_id: userId,
          })
          .where(
            sql`${schema.savedView.id} = ${before.id}::uuid and ${schema.savedView.version} = ${before.version}`,
          )
          .returning()
      )[0];
      if (!updated) throw new ApiError({ code: 'CONFLICT', field: 'expected_version' });
      await record(context, 'saved_view.update', 'update', updated, before);
      return present(updated, userId, manager);
    } catch (error) {
      if (isUnique(error)) throw new ApiError({ code: 'UNIQUE', field: 'name' });
      throw error;
    }
  };

  const remove: OperationHandler<typeof savedViewDelete> = async (input, context) => {
    const userId = selfOf(context);
    const row = await load(input.id, context);
    if (row.is_system) throw domainError('SYSTEM_VIEW_IMMUTABLE');
    if (!editable(row, userId, canManage(context))) {
      throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: [MANAGE] } });
    }
    await db.delete(schema.savedView).where(sql`${schema.savedView.id} = ${row.id}::uuid`);
    await record(context, 'saved_view.delete', 'delete', row, row);
    return { ok: true as const };
  };

  const reorder: OperationHandler<typeof savedViewReorder> = async (input, context) => {
    requireList(input.resource_key, context);
    const uuids = input.ids.map((id, index) => {
      const uuid = decodePublicId('svw', id);
      if (!uuid) throw new ApiError({ code: 'NOT_FOUND', field: `ids.${String(index)}` });
      return uuid;
    });
    const rows = await db
      .select()
      .from(schema.savedView)
      .where(sql`${schema.savedView.resource_key} = ${input.resource_key}`);
    const known = new Set(
      rows.filter((row) => row.is_system || row.visibility === 'shared').map((row) => row.id),
    );
    for (const [index, uuid] of uuids.entries()) {
      if (!known.has(uuid))
        throw new ApiError({ code: 'NOT_FOUND', field: `ids.${String(index)}` });
    }
    for (const [index, uuid] of uuids.entries()) {
      await db
        .update(schema.savedView)
        .set({ sort_order: index })
        .where(sql`${schema.savedView.id} = ${uuid}::uuid`);
    }
    return { ok: true as const };
  };

  const setDefault: OperationHandler<typeof savedViewSetDefault> = async (input, context) => {
    const environment = environmentOf(context);
    const userId = selfOf(context);
    requireList(input.resource_key, context);
    if (input.id !== null) {
      const row = await load(input.id, context);
      if (row.resource_key !== input.resource_key) {
        throw new ApiError({ code: 'INVALID_REFERENCE', field: 'id' });
      }
    }
    const key = `lists.${input.resource_key}`;
    const current = ((await preferenceValue(userId, key)) ?? {}) as Record<string, unknown>;
    const next = { ...current, default_view_id: input.id };
    await writePreference(environment.id, userId, key, next);
    return { default_view_id: input.id };
  };

  const duplicate: OperationHandler<typeof savedViewDuplicate> = async (input, context) => {
    const source = await load(input.id, context);
    const created = await insert(
      {
        resource_key: source.resource_key as SavedViewResource,
        visibility: input.visibility,
        shared_role_ids:
          input.visibility === 'shared'
            ? source.shared_role_ids.map((id) => encodePublicId('rol', id))
            : undefined,
        definition: source.definition as SavedView['definition'],
        name: input.name,
        description: source.description,
        icon: source.icon,
        color: source.color,
      },
      context,
    );
    return present(created, selfOf(context), canManage(context));
  };

  // -- Preferences ---------------------------------------------------------------------------

  async function storedValues(userId: string): Promise<Map<string, unknown>> {
    const rows = await db
      .select()
      .from(schema.userPreference)
      .where(sql`${schema.userPreference.user_id} = ${userId}::uuid`);
    return new Map(rows.map((row) => [row.key, row.value]));
  }

  const preferenceGet: OperationHandler<typeof userPreferenceGet> = async (input, context) => {
    const userId = selfOf(context);
    environmentOf(context);
    const patterns = (typeof input.keys === 'string' ? input.keys.split(',') : input.keys).map(
      (key) => key.trim(),
    );
    const stored = await storedValues(userId);
    const values: Record<string, unknown> = {};
    const defaults: string[] = [];
    for (const pattern of patterns) {
      const wildcard = pattern.endsWith('.*');
      if (wildcard) {
        for (const [key, value] of stored) {
          if (matchesKeyPattern(pattern, key)) values[key] = value;
        }
        continue;
      }
      const lookup = preferenceSchema(pattern);
      if (lookup.kind === 'unknown') throw domainError('PREFERENCE_KEY_UNKNOWN', 'keys');
      if (lookup.kind === 'other_scope') throw domainError('PREFERENCE_SCOPE_INVALID', 'keys');
      if (stored.has(pattern)) values[pattern] = stored.get(pattern);
      else {
        values[pattern] = lookup.fallback;
        defaults.push(pattern);
      }
    }
    return { values, defaults };
  };

  const preferenceSet: OperationHandler<typeof userPreferenceSet> = async (input, context) => {
    const environment = environmentOf(context);
    const userId = selfOf(context);
    const checked = input.items.map((item, index) => {
      const at = `items.${String(index)}`;
      const lookup = preferenceSchema(item.key);
      if (lookup.kind === 'unknown') throw domainError('PREFERENCE_KEY_UNKNOWN', `${at}.key`);
      if (lookup.kind === 'other_scope') throw domainError('PREFERENCE_SCOPE_INVALID', `${at}.key`);
      const parsed = lookup.schema.safeParse(item.value);
      if (!parsed.success) {
        throw new ApiError({
          code: 'INVALID',
          field: `${at}.value`,
          details: { reason: parsed.error.issues[0]?.message ?? 'schema' },
        });
      }
      if (Buffer.byteLength(JSON.stringify(parsed.data)) > PREFERENCE_MAX_VALUE_BYTES) {
        throw new ApiError({
          code: 'INVALID',
          field: `${at}.value`,
          details: { reason: 'too_large' },
        });
      }
      return { key: item.key, value: parsed.data };
    });
    const stored = await storedValues(userId);
    const total = new Set([...stored.keys(), ...checked.map((item) => item.key)]).size;
    if (total > PREFERENCE_MAX_KEYS) {
      throw new ApiError({ code: 'PLAN_LIMIT_EXCEEDED', details: { limit: PREFERENCE_MAX_KEYS } });
    }
    for (const item of checked) {
      await writePreference(environment.id, userId, item.key, item.value);
    }
    return { values: Object.fromEntries(checked.map((item) => [item.key, item.value])) };
  };

  const preferenceDelete: OperationHandler<typeof userPreferenceDelete> = async (
    input,
    context,
  ) => {
    const userId = selfOf(context);
    environmentOf(context);
    for (const [index, key] of input.keys.entries()) {
      if (preferenceSchema(key).kind === 'unknown') {
        throw domainError('PREFERENCE_KEY_UNKNOWN', `keys.${String(index)}`);
      }
    }
    await db.delete(schema.userPreference).where(
      sql`${schema.userPreference.user_id} = ${userId}::uuid and ${schema.userPreference.key} in (${sql.join(
        input.keys.map((key) => sql`${key}`),
        sql`, `,
      )})`,
    );
    return { ok: true as const };
  };

  const recordVisit: OperationHandler<typeof navRecordVisit> = async (input, context) => {
    const environment = environmentOf(context);
    const userId = selfOf(context);
    const current = ((await preferenceValue(userId, 'nav.recent')) ?? []) as {
      entity_type: string;
      entity_id: string;
    }[];
    const next = [
      {
        entity_type: input.entity_type,
        entity_id: input.entity_id,
        label: input.label,
        route: input.route,
        visited_at: new Date().toISOString(),
      },
      ...current.filter(
        (item) => !(item.entity_type === input.entity_type && item.entity_id === input.entity_id),
      ),
    ].slice(0, 20);
    await writePreference(environment.id, userId, 'nav.recent', next);
    return { ok: true as const };
  };

  return {
    list,
    get,
    create,
    update,
    remove,
    reorder,
    setDefault,
    duplicate,
    preferenceGet,
    preferenceSet,
    preferenceDelete,
    recordVisit,
  };
}
