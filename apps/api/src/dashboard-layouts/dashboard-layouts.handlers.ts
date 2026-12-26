import {
  ApiError,
  HOME_GRID_COLUMNS,
  HOME_WIDGETS,
  SYSTEM_HOME_LAYOUTS,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  isHomeWidget,
  widgetsOverlap,
  type DashboardLayout,
  type HomeWidget,
  type dashboardLayoutDeleteShared,
  type dashboardLayoutGet,
  type dashboardLayoutListShared,
  type dashboardLayoutResetMine,
  type dashboardLayoutSaveMine,
  type dashboardLayoutSaveShared,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';

type Row = typeof schema.dashboardLayout.$inferSelect;
type WidgetInput = Omit<HomeWidget, 'widget_key'> & { widget_key: string };
type LayoutKey = DashboardLayout['layout_key'];
type RoleRow = { id: string; name: string; key: string | null };
type Shared = { scope: 'role' | 'environment_default'; role_id?: string | undefined };
export type DashboardLayoutsDependencies = { audit: AuditWriter };

const MESSAGES = {
  WIDGET_UNKNOWN: 'This widget does not exist.',
  WIDGET_SIZE_INVALID: 'The widget does not fit in the grid, or is smaller or larger than allowed.',
  WIDGET_CONFIG_INVALID: 'The settings of the widget are not valid.',
  LAYOUT_OVERLAP: 'Two widgets take the same place.',
} as const;

function layoutError(code: keyof typeof MESSAGES, index: number, details?: object): ApiError {
  return new ApiError(
    {
      code,
      field: `widgets.${String(index)}`,
      message: MESSAGES[code],
      messageKey: `errors.${code}`,
      ...(details === undefined ? {} : { details: { ...details } }),
    },
    { status: 422 },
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

/** §5.4.1: known widgets with their sizes and settings, inside the grid and beside each other. */
function checkedWidgets(widgets: readonly WidgetInput[]): HomeWidget[] {
  const ids = new Set<string>();
  const checked = widgets.map((widget, index) => {
    const { widget_key } = widget;
    if (!isHomeWidget(widget_key)) throw layoutError('WIDGET_UNKNOWN', index);
    const { min, max, config } = HOME_WIDGETS[widget_key];
    const fits =
      widget.w >= min.w &&
      widget.w <= max.w &&
      widget.h >= min.h &&
      widget.h <= max.h &&
      widget.x + widget.w <= HOME_GRID_COLUMNS;
    if (!fits) throw layoutError('WIDGET_SIZE_INVALID', index, { min, max });
    const parsed = config.safeParse(widget.config);
    if (!parsed.success) {
      throw layoutError('WIDGET_CONFIG_INVALID', index, {
        reason: parsed.error.issues[0]?.message ?? 'schema',
      });
    }
    if (ids.has(widget.instance_id)) {
      throw new ApiError({ code: 'UNIQUE', field: `widgets.${String(index)}.instance_id` });
    }
    ids.add(widget.instance_id);
    return { ...widget, widget_key, config: parsed.data };
  });
  for (const [index, widget] of checked.entries()) {
    if (checked.slice(0, index).some((other) => widgetsOverlap(widget, other))) {
      throw layoutError('LAYOUT_OVERLAP', index);
    }
  }
  return checked;
}

const t = schema.dashboardLayout;

export function dashboardLayoutsHandlers(deps: DashboardLayoutsDependencies) {
  async function stored(key: LayoutKey, where: SQL): Promise<Row | undefined> {
    return (
      await db
        .select()
        .from(t)
        .where(sql`${t.layout_key} = ${key} and ${where}`)
    )[0];
  }

  /** The caller's roles here, highest first: super access, then the most permissions (BR-F25-30). */
  async function rolesOf(userId: string, context: OperationContext): Promise<RoleRow[]> {
    const environment = environmentOf(context);
    const result = await db.execute<RoleRow>(sql`
      select r.id, r.name, r.key from role r
      where r.id in (
        select ra.role_id from role_assignment ra
        join organization_member m on m.id = ra.member_id
        where m.user_account_id = ${userId}::uuid
          and (ra.expires_at is null or ra.expires_at > now())
          and (ra.environment_types is null or ${environment.kind} = any(ra.environment_types))
          and (ra.scope_type = 'organization'
            or (ra.scope_type = 'store' and ra.store_id = ${environment.storeId}::uuid)
            or (ra.scope_type = 'environment' and ra.environment_id = ${environment.id}::uuid)))
      order by r.has_super_access desc,
        (select count(*) from role_permission rp where rp.role_id = r.id) desc, r.name, r.id`);
    return result.rows;
  }

  function present(
    key: LayoutKey,
    from: DashboardLayout['resolved_from'],
    widgets: readonly WidgetInput[],
    context: OperationContext,
    extra: { role?: RoleRow | undefined; version?: number } = {},
  ): DashboardLayout {
    const { permissions } = context.principal;
    return {
      layout_key: key,
      resolved_from: from,
      role: extra.role ? { id: encodePublicId('rol', extra.role.id), name: extra.role.name } : null,
      // A widget that left the catalog since is ignored (§5.4.1).
      widgets: widgets.flatMap((widget) => {
        const { widget_key } = widget;
        if (!isHomeWidget(widget_key)) return [];
        const visible = HOME_WIDGETS[widget_key].permissions.every((code) => permissions.has(code));
        return [{ ...widget, widget_key, visible }];
      }),
      version: extra.version ?? null,
    };
  }

  async function resolve(key: LayoutKey, context: OperationContext): Promise<DashboardLayout> {
    const userId = selfOf(context);
    const mine = await stored(key, sql`${t.scope} = 'user' and ${t.user_id} = ${userId}::uuid`);
    if (mine) return present(key, 'user', mine.widgets, context, { version: mine.version });
    const [roles, shared] = await Promise.all([
      rolesOf(userId, context),
      db
        .select()
        .from(t)
        .where(sql`${t.layout_key} = ${key} and ${t.scope} <> 'user'`),
    ]);
    for (const role of roles) {
      const row = shared.find((item) => item.role_id === role.id);
      if (row) return present(key, 'role', row.widgets, context, { role, version: row.version });
    }
    const fallback = shared.find((row) => row.scope === 'environment_default');
    if (fallback) {
      return present(key, 'environment_default', fallback.widgets, context, {
        version: fallback.version,
      });
    }
    const system =
      SYSTEM_HOME_LAYOUTS[roles[0]?.key ?? 'default'] ?? SYSTEM_HOME_LAYOUTS['default'] ?? [];
    return present(key, 'system', system, context);
  }

  async function targetOf(input: Shared): Promise<{ where: SQL; role: RoleRow | null }> {
    if (input.scope === 'environment_default') {
      return { where: sql`${t.scope} = 'environment_default'`, role: null };
    }
    const id = input.role_id === undefined ? null : decodePublicId('rol', input.role_id);
    const role = id
      ? (await db.execute<RoleRow>(sql`select id, name, key from role where id = ${id}::uuid`))
          .rows[0]
      : undefined;
    if (!role) throw new ApiError({ code: 'INVALID_REFERENCE', field: 'role_id' });
    return { where: sql`${t.scope} = 'role' and ${t.role_id} = ${role.id}::uuid`, role };
  }

  const presentShared = (row: Row, role: RoleRow | null) => ({
    scope: row.scope as Shared['scope'],
    role: role ? { id: encodePublicId('rol', role.id), name: role.name } : null,
    version: row.version,
    updated_at: new Date(row.updated_at).toISOString(),
  });

  /** Only shared layouts are audited: a personal one concerns nobody else (F25 §10). */
  async function record(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete',
    row: Row,
    role: RoleRow | null,
    before: Row | null,
  ): Promise<void> {
    const environment = environmentOf(context);
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: { type: 'dashboard_layout', id: row.id, display: role?.name ?? row.layout_key },
      actor: context.principal.actor,
      before: before && { scope: before.scope, widgets: before.widgets },
      after: action === 'delete' ? null : { scope: row.scope, widgets: row.widgets },
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      ...(context.via ? { via: context.via } : {}),
    });
  }

  async function write(
    before: Row | undefined,
    values: Pick<typeof t.$inferInsert, 'layout_key' | 'scope' | 'role_id' | 'user_id'>,
    widgets: HomeWidget[],
    context: OperationContext,
  ): Promise<Row> {
    const userId = selfOf(context);
    const by = { updated_by_type: 'user', updated_by_id: userId } as const;
    const rows = before
      ? await db
          .update(t)
          .set({ widgets, version: before.version + 1, updated_at: new Date(), ...by })
          .where(sql`${t.id} = ${before.id}::uuid and ${t.version} = ${before.version}`)
          .returning()
      : await db
          .insert(t)
          .values({
            ...values,
            environment_id: environmentOf(context).id,
            widgets,
            created_by_type: 'user',
            created_by_id: userId,
            ...by,
          })
          .onConflictDoNothing()
          .returning();
    // Someone else saved it in between.
    if (!rows[0]) throw new ApiError({ code: 'CONFLICT', field: 'expected_version' });
    return rows[0];
  }

  const get: OperationHandler<typeof dashboardLayoutGet> = (input, context) =>
    resolve(input.layout_key, context);

  const saveMine: OperationHandler<typeof dashboardLayoutSaveMine> = async (input, context) => {
    const userId = selfOf(context);
    const widgets = checkedWidgets(input.widgets);
    const before = await stored(
      input.layout_key,
      sql`${t.scope} = 'user' and ${t.user_id} = ${userId}::uuid`,
    );
    const row = await write(
      before,
      { layout_key: input.layout_key, scope: 'user', user_id: userId },
      widgets,
      context,
    );
    return present(input.layout_key, 'user', row.widgets, context, { version: row.version });
  };

  const resetMine: OperationHandler<typeof dashboardLayoutResetMine> = async (input, context) => {
    await db
      .delete(t)
      .where(
        sql`${t.layout_key} = ${input.layout_key} and ${t.scope} = 'user' and ${t.user_id} = ${selfOf(context)}::uuid`,
      );
    return resolve(input.layout_key, context);
  };

  const listShared: OperationHandler<typeof dashboardLayoutListShared> = async (input) => {
    const [rows, roles] = await Promise.all([
      db
        .select()
        .from(t)
        .where(sql`${t.layout_key} = ${input.layout_key} and ${t.scope} <> 'user'`),
      db.execute<RoleRow>(sql`select id, name, key from role order by name, id`),
    ]);
    const byId = new Map(roles.rows.map((role) => [role.id, role]));
    return {
      items: rows.map((row) => presentShared(row, byId.get(row.role_id ?? '') ?? null)),
      roles: roles.rows.map((role) => ({ id: encodePublicId('rol', role.id), name: role.name })),
    };
  };

  const saveShared: OperationHandler<typeof dashboardLayoutSaveShared> = async (input, context) => {
    const { where, role } = await targetOf(input);
    const widgets = checkedWidgets(input.widgets);
    const before = await stored(input.layout_key, where);
    if (before) assertExpectedVersion(before.version, input.expected_version);
    const row = await write(
      before,
      { layout_key: input.layout_key, scope: input.scope, role_id: role?.id ?? null },
      widgets,
      context,
    );
    await record(
      context,
      'dashboard_layout.save_shared',
      before ? 'update' : 'create',
      row,
      role,
      before ?? null,
    );
    return presentShared(row, role);
  };

  const deleteShared: OperationHandler<typeof dashboardLayoutDeleteShared> = async (
    input,
    context,
  ) => {
    const { where, role } = await targetOf(input);
    const row = await stored(input.layout_key, where);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'scope' });
    await db.delete(t).where(sql`${t.id} = ${row.id}::uuid`);
    await record(context, 'dashboard_layout.delete_shared', 'delete', row, role, row);
    return { ok: true as const };
  };

  return { get, saveMine, resetMine, listShared, saveShared, deleteShared };
}
