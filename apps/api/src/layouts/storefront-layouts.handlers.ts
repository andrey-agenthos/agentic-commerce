import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type LayoutWriteResult,
  type ListSpec,
  type StorefrontLayoutSummary,
  type storefrontLayoutAddSection,
  type storefrontLayoutAllowedActions,
  type storefrontLayoutCreate,
  type storefrontLayoutDelete,
  type storefrontLayoutGet,
  type storefrontLayoutList,
  type storefrontLayoutMoveSection,
  type storefrontLayoutRemoveSection,
  type storefrontLayoutSetFields,
  type storefrontLayoutSetSectionLayout,
  type storefrontLayoutSetSlotBlock,
  type storefrontLayoutTargets,
  type storefrontLayoutUpdate,
  type storefrontLayoutValidate,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  checkReferences,
  classifyChange,
  seedDocument,
  switchSectionLayout,
  validateDocument,
  type BlockNode,
  type ChangeClass,
  type Definitions,
  type FieldSpec,
  type Issue,
  type LayoutDocument,
  type Reference,
  type SectionNode,
  type TargetType,
} from '@commerce/layouts';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { allowedActions } from './allowed-actions.js';
import { documentIssues, isUniqueViolation, layoutError, presentIssue } from './errors.js';
import { outdatedTranslations, translationOf } from './layout-translations.js';
import {
  activeDefinitions,
  anyTargetUuid,
  auditColumns,
  clearAttention,
  eventSnapshot,
  layoutFacts,
  loadClientByKey,
  loadClientRow,
  loadLayout,
  newPreviewSecret,
  presentLayout,
  presentSummary,
  targetUuid,
  viewLayout,
  type ClientRow,
  type LayoutRow,
} from './layout-store.js';
import type { LayoutsDependencies } from './ports.js';

// F27 §9.1 layouts (slice F27.3): create, read, the whole-document and granular draft writes,
// `allowed_actions`, `validate` and delete. Every draft write goes through `writeDraft`: validation
// against the active definitions (§8.4), reference checks (BR-F27-15), the content/structure
// classification (§8.5) and the channel restriction (BR-F27-18).

const LIST: ListSpec = {
  sortable: ['created_at', 'updated_at'],
  defaultSort: [{ field: 'created_at' }],
};
const COLUMNS: SortColumns = {
  id: sql`l.id`,
  created_at: sql`l.created_at`,
  updated_at: sql`l.updated_at`,
};
/** §10.1: draft writes emit `storefront_layout.updated` at most once per layout per 10 s. */
const UPDATED_EVENT_WINDOW_MS = 10_000;

const clone = <T>(value: T): T => structuredClone(value);
const assetIds = (references: readonly Reference[]) =>
  references.flatMap((ref) => (ref.kind === 'asset' ? [ref.asset_id] : []));

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

const has = (context: OperationContext, code: string) => context.principal.permissions.has(code);

/** BR-F27-11: a structure change without `layouts:structure`. */
function structureDenied(): ApiError {
  return new ApiError({
    code: 'PERMISSION_DENIED',
    details: { change: 'structure', missing: 'layouts:structure' },
  });
}

function withFieldDefaults(
  specs: Record<string, FieldSpec> | undefined,
  values: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(specs ?? {})) {
    if (spec['default'] !== undefined) out[key] = clone(spec['default']);
  }
  return { ...out, ...(values ?? {}) };
}

type Located =
  | { kind: 'section'; zone: string; index: number; section: SectionNode }
  | { kind: 'slot'; section: SectionNode; slot: string; block: BlockNode }
  | { kind: 'unplaced'; section: SectionNode; index: number; block: BlockNode };

/** Finds a node of a document by id: a section, a block in a slot, or an unplaced block. */
function locate(doc: LayoutDocument, nodeId: string): Located | undefined {
  for (const [zone, sections] of Object.entries(doc.zones)) {
    for (const [index, section] of sections.entries()) {
      if (section.id === nodeId) return { kind: 'section', zone, index, section };
      for (const [slot, block] of Object.entries(section.slots)) {
        if (block.id === nodeId) return { kind: 'slot', section, slot, block };
      }
      for (const [i, block] of (section.unplaced ?? []).entries()) {
        if (block.id === nodeId) return { kind: 'unplaced', section, index: i, block };
      }
    }
  }
  return undefined;
}

const nodeNotFound = (field = 'node_id') =>
  new ApiError({ code: 'NOT_FOUND', field, details: { resource: 'layout_node' } });

export function storefrontLayoutHandlers(deps: LayoutsDependencies) {
  /** BR-F27-18: a channel-restricted caller writes only layouts of its channels, never all-channel ones. */
  async function assertChannelWrite(
    context: OperationContext,
    channelId: string | null,
  ): Promise<void> {
    const allowed = await deps.channelAccess.allowed(context);
    if (allowed === null) return;
    if (channelId === null || !allowed.has(channelId)) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'channel_id',
        details: { reason: 'channel_restricted' },
      });
    }
  }

  /** Readers restricted to channels see all-channel layouts and those of their channels. */
  async function assertChannelRead(context: OperationContext, row: LayoutRow): Promise<void> {
    const allowed = await deps.channelAccess.allowed(context);
    if (allowed === null || row.channel_id === null || allowed.has(row.channel_id)) return;
    throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
  }

  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    before: LayoutRow | null,
    after: LayoutRow | null,
    clientKey: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const environment = environmentOf(context);
    const row = after ?? before;
    if (!row) return;
    await deps.audit.write({
      operation,
      action,
      organizationId: environment.organizationId,
      storeId: environment.storeId,
      environmentId: environment.id,
      resource: {
        type: 'storefront_layout',
        id: row.id,
        display: `${clientKey} · ${row.target_type}${row.target_key ? ` ${row.target_key}` : ''}`,
        channelId: row.channel_id,
      },
      actor: context.principal.actor,
      before: before ? auditColumns(before) : null,
      after: after ? auditColumns(after) : null,
      context: extra,
      requestId: context.requestId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
      via: context.via,
    });
  }

  const actorOf = (context: OperationContext) => {
    const { type, id } = context.principal.actor;
    return { type: type as 'user', id };
  };
  const via = (context: OperationContext) => (context.via ? { actorVia: context.via } : {});

  /** Looks up the facts of a document's references and checks them (BR-F27-15). */
  async function checkRefs(references: readonly Reference[]) {
    if (references.length === 0) return { issues: [] as Issue[], warnings: [] as Issue[] };
    return checkReferences(references, await deps.references.facts(references));
  }

  type WriteOptions = {
    /** Granular operations have a fixed class (§8.5); `update` is classified. */
    fixed?: Exclude<ChangeClass, 'none'>;
    expectedVersion?: number | undefined;
    operation: string;
    /** Node ids to keep as known instead of the stored draft's (`restore_revision`, BR-F27-13). */
    known?: LayoutDocument;
    /** Extra columns written with the draft. */
    set?: Partial<typeof schema.storefrontLayout.$inferInsert>;
    /** Extra audit context. */
    auditContext?: Record<string, unknown>;
  };

  /**
   * The draft write of every path (BR-F27-10, 11, 15, 21): validates `candidate` against the
   * client's active definitions with the stored draft as `previous`, checks references, enforces
   * the change class, stores the draft and keeps asset usage, attention, events and audit in step.
   */
  async function writeDraft(
    context: OperationContext,
    row: LayoutRow,
    candidate: unknown,
    options: WriteOptions,
  ): Promise<{ result: LayoutWriteResult; document: LayoutDocument }> {
    environmentOf(context);
    assertExpectedVersion(row.version, options.expectedVersion);
    await assertChannelWrite(context, row.channel_id);
    const client = await loadClientRow(row.storefront_client_id);
    const { version, definitions } = await activeDefinitions(client);
    const previous = row.draft_document as unknown as LayoutDocument;
    const checked = validateDocument(candidate, definitions, {
      templateKey: row.template_key,
      targetType: row.target_type,
      phase: 'write',
      previous: options.known ?? previous,
    });
    if (!checked.valid || !checked.document) throw documentIssues(checked.issues);
    const refs = await checkRefs(checked.references);
    if (refs.issues.length > 0) throw documentIssues(refs.issues);
    const document = checked.document;
    const classified = classifyChange(previous, document);
    const changeClass: ChangeClass = classified === 'none' ? 'none' : (options.fixed ?? classified);
    if (changeClass === 'structure' && !has(context, 'layouts:structure')) throw structureDenied();
    const warnings = [...checked.warnings, ...refs.warnings].map((issue) => presentIssue(issue));

    const revalidated = row.draft_definition_version_id !== version.id;
    const recovered = row.attention_state === 'needs_attention';
    if (changeClass === 'none' && !revalidated && !recovered && !options.set) {
      return {
        result: { layout: await viewLayout(row), change_class: 'none', warnings },
        document,
      };
    }
    const actor = context.principal.actor;
    const now = Date.now();
    const emitUpdated =
      changeClass !== 'none' &&
      (row.updated_event_at === null ||
        now - new Date(row.updated_event_at).getTime() >= UPDATED_EVENT_WINDOW_MS);
    const [updated] = await db
      .update(schema.storefrontLayout)
      .set({
        draft_document: document,
        draft_definition_version_id: version.id,
        ...(changeClass === 'none' ? {} : { has_unpublished_changes: true }),
        version: sql`${schema.storefrontLayout.version} + 1`,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
        ...(emitUpdated ? { updated_event_at: sql`now()` } : {}),
        ...options.set,
      })
      .where(sql`${schema.storefrontLayout.id} = ${row.id}`)
      .returning();
    if (!updated) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    let current = updated;
    if (recovered) {
      // BR-F27-05: the draft validates against the active definitions again.
      await clearAttention(updated, actorOf(context), {
        via: context.via,
        correlationId: context.requestId,
      });
      current = { ...updated, attention_state: 'ok', attention_reasons: [] };
    }
    await deps.assets.sync(row.id, 'layout.draft', assetIds(checked.references));
    const facts = await layoutFacts(current);
    const layout = presentLayout(current, facts);
    if (emitUpdated) {
      await emitEvent({
        type: 'storefront_layout.updated',
        subject: { id: row.id },
        data: { ...eventSnapshot(layout), change_class: changeClass },
        actor: actorOf(context),
        ...via(context),
        correlationId: context.requestId,
      });
    }
    await audit(context, options.operation, 'update', row, current, facts.clientKey, {
      change_class: changeClass,
      ...options.auditContext,
    });
    return { result: { layout, change_class: changeClass, warnings }, document };
  }

  const draftOf = (row: LayoutRow) => clone(row.draft_document) as unknown as LayoutDocument;

  async function definitionsOf(row: LayoutRow): Promise<Definitions> {
    return (await activeDefinitions(await loadClientRow(row.storefront_client_id))).definitions;
  }

  // ---- reads ----

  const get: OperationHandler<typeof storefrontLayoutGet> = async (input, context) => {
    const row = await loadLayout(input.id);
    await assertChannelRead(context, row);
    const layout = await viewLayout(row);
    if (input.locale === undefined) return layout;
    const translation = await translationOf(
      row.id,
      input.locale,
      row.draft_document as unknown as LayoutDocument,
      await definitionsOf(row),
    );
    return { ...layout, translation };
  };

  const list: OperationHandler<typeof storefrontLayoutList> = async (input, context) => {
    const resolved = resolveList(input, LIST);
    const filter = {
      client_key: input.client_key,
      target_type: input.target_type,
      target_id: input.target_id,
      target_key: input.target_key,
      channel_id: input.channel_id,
      attention_state: input.attention_state,
      has_unpublished_changes: input.has_unpublished_changes,
      template_key: input.template_key,
    };
    const cursorQuery = {
      op: 'storefront_layout.list',
      filter,
      search: resolved.search,
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const conditions: SQL[] = [sql`true`];
    if (input.client_key !== undefined) {
      conditions.push(
        sql`(c.key = ${input.client_key} or c.id::text = ${
          decodePublicId('sfc', input.client_key) ?? ''
        })`,
      );
    }
    if (input.target_type !== undefined) conditions.push(sql`l.target_type = ${input.target_type}`);
    if (input.target_id !== undefined) {
      const id =
        input.target_type === undefined
          ? anyTargetUuid(input.target_id)
          : targetUuid(input.target_type, input.target_id);
      conditions.push(id === undefined ? sql`false` : sql`l.target_id = ${id}::uuid`);
    }
    if (input.target_key !== undefined) conditions.push(sql`l.target_key = ${input.target_key}`);
    if (input.channel_id !== undefined) {
      const id = decodePublicId('chn', input.channel_id);
      conditions.push(id === undefined ? sql`false` : sql`l.channel_id = ${id}::uuid`);
    }
    if (input.attention_state !== undefined) {
      conditions.push(sql`l.attention_state = ${input.attention_state}`);
    }
    if (input.has_unpublished_changes !== undefined) {
      conditions.push(sql`l.has_unpublished_changes = ${input.has_unpublished_changes}`);
    }
    if (input.template_key !== undefined) {
      conditions.push(sql`l.template_key = ${input.template_key}`);
    }
    const allowed = await deps.channelAccess.allowed(context);
    if (allowed !== null) {
      const ids = [...allowed];
      conditions.push(
        ids.length === 0
          ? sql`l.channel_id is null`
          : sql`(l.channel_id is null or l.channel_id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}))`,
      );
    }
    if (after) conditions.push(keysetWhere(resolved.sort, after, COLUMNS));
    const found = await db.execute<{ id: string; created_at: Date; updated_at: Date }>(sql`
      select l.id, l.created_at, l.updated_at
        from storefront_layout l join storefront_client c on c.id = l.storefront_client_id
       where ${sql.join(conditions, sql` and `)}
       order by ${orderBy(resolved.sort, COLUMNS)}
       limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const items: StorefrontLayoutSummary[] = [];
    for (const { id } of page.items) {
      const rows = await db
        .select()
        .from(schema.storefrontLayout)
        .where(sql`${schema.storefrontLayout.id} = ${id}`)
        .limit(1);
      const row = rows[0];
      if (row) items.push(presentSummary(row, await layoutFacts(row)));
    }
    return { items, page_info: page.page_info };
  };

  // ---- create ----

  /** Checks the target of a new layout against its type and the template (§5.3 CHECK, §9.1). */
  async function resolveTarget(
    input: { type: TargetType; id?: string | null | undefined; key?: string | null | undefined },
    template: Definitions['templates'][string],
  ): Promise<{ id: string | null; key: string | null }> {
    const id = input.id ?? null;
    const key = input.key ?? null;
    const shapeError = (field: string, reason: string) =>
      new ApiError({ code: 'INVALID', field, details: { reason } });
    switch (input.type) {
      case 'home':
        if (id !== null) throw shapeError('target.id', 'not_allowed');
        if (key !== null) throw shapeError('target.key', 'not_allowed');
        break;
      case 'custom':
        if (id !== null) throw shapeError('target.id', 'not_allowed');
        if (key === null) throw new ApiError({ code: 'REQUIRED', field: 'target.key' });
        if (!(template.custom_keys ?? []).includes(key)) {
          throw layoutError('TEMPLATE_TARGET_MISMATCH', 'target.key', { key });
        }
        break;
      case 'product':
      case 'page':
        if (id !== null && key !== null) throw shapeError('target', 'id_or_key');
        break;
      case 'category':
      case 'collection':
      case 'brand':
        if (key !== null) throw shapeError('target.key', 'not_allowed');
        break;
    }
    let uuid: string | null = null;
    if (id !== null) {
      uuid = targetUuid(input.type, id) ?? null;
      if (uuid === null || !(await deps.references.targetExists(input.type as never, uuid))) {
        throw layoutError('REFERENCE_NOT_FOUND', 'target.id', { entity_type: input.type, id });
      }
    }
    if (key !== null && (input.type === 'product' || input.type === 'page')) {
      if (!(await deps.references.groupExists(input.type, key))) {
        throw layoutError('REFERENCE_NOT_FOUND', 'target.key', {
          entity_type: `${input.type}_type`,
          key,
        });
      }
    }
    return { id: uuid, key };
  }

  async function resolveLayoutChannel(
    client: ClientRow,
    reference: string | null | undefined,
  ): Promise<string | null> {
    if (reference === undefined || reference === null) return null;
    const found = await deps.channels.resolve([reference]);
    const id = found.get(reference);
    if (id === undefined) {
      throw new ApiError({
        code: 'INVALID_REFERENCE',
        field: 'channel_id',
        details: { reference, resource: 'channel' },
      });
    }
    if (client.channel_ids.length > 0 && !client.channel_ids.includes(id)) {
      throw layoutError('CHANNEL_NOT_SERVED', 'channel_id', { channel_id: reference });
    }
    return id;
  }

  const create: OperationHandler<typeof storefrontLayoutCreate> = async (input, context) => {
    const environment = environmentOf(context);
    const client = await loadClientByKey(input.client_key);
    const { version, definitions } = await activeDefinitions(client);
    const template = Object.hasOwn(definitions.templates, input.template_key)
      ? definitions.templates[input.template_key]
      : undefined;
    if (!template) {
      throw layoutError('TEMPLATE_UNKNOWN', 'template_key', { template: input.template_key });
    }
    if (!template.targets.includes(input.target.type)) {
      throw layoutError('TEMPLATE_TARGET_MISMATCH', 'template_key', {
        template: input.template_key,
        target_type: input.target.type,
      });
    }
    const target = await resolveTarget(input.target, template);
    const channelId = await resolveLayoutChannel(client, input.channel_id);
    await assertChannelWrite(context, channelId);

    // BR-F27-19: every non-fixed zone starts with the template's default sections.
    const document = seedDocument(definitions, input.template_key);
    const seeded = validateDocument(document, definitions, {
      templateKey: input.template_key,
      phase: 'write',
      previous: document,
      skipTargetCheck: true,
    });
    const refs = await checkRefs(seeded.references);
    const actor = context.principal.actor;
    let row: LayoutRow | undefined;
    try {
      [row] = await db
        .insert(schema.storefrontLayout)
        .values({
          environment_id: environment.id,
          storefront_client_id: client.id,
          target_type: input.target.type,
          target_id: target.id,
          target_key: target.key,
          channel_id: channelId,
          template_key: input.template_key,
          draft_document: document,
          draft_definition_version_id: version.id,
          preview_secret: newPreviewSecret(),
          metadata: input.metadata ?? {},
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiError({ code: 'UNIQUE', field: 'target', details: { client: client.key } });
      }
      throw error;
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    if (refs.issues.length === 0) {
      await deps.assets.sync(row.id, 'layout.draft', assetIds(seeded.references));
    }
    const layout = await viewLayout(row);
    await emitEvent({
      type: 'storefront_layout.created',
      subject: { id: row.id },
      data: eventSnapshot(layout),
      actor: actorOf(context),
      ...via(context),
      correlationId: context.requestId,
    });
    await audit(context, 'storefront_layout.create', 'create', null, row, client.key);
    return layout;
  };

  // ---- whole-document write ----

  const update: OperationHandler<typeof storefrontLayoutUpdate> = async (input, context) => {
    const row = await loadLayout(input.id, { lock: true });
    const { result } = await writeDraft(context, row, input.draft_document, {
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.update',
    });
    return result;
  };

  // ---- granular writes (§9.1; fixed classes per §8.5) ----

  const addSection: OperationHandler<typeof storefrontLayoutAddSection> = async (
    input,
    context,
  ) => {
    const row = await loadLayout(input.id, { lock: true });
    const definitions = await definitionsOf(row);
    const doc = draftOf(row);
    const zone = doc.zones[input.zone] ?? [];
    const position = Math.min(input.position ?? zone.length, zone.length);
    const node = {
      type: input.type,
      ...(input.layout === undefined ? {} : { layout: input.layout }),
      variant: input.variant ?? null,
      fields: withFieldDefaults(definitions.sections[input.type]?.fields, input.fields),
      slots: {},
    };
    zone.splice(position, 0, node as unknown as SectionNode);
    doc.zones[input.zone] = zone;
    const { result, document } = await writeDraft(context, row, doc, {
      fixed: 'structure',
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.add_section',
    });
    return { ...result, node_id: document.zones[input.zone]?.[position]?.id ?? null };
  };

  const moveSection: OperationHandler<typeof storefrontLayoutMoveSection> = async (
    input,
    context,
  ) => {
    const row = await loadLayout(input.id, { lock: true });
    const doc = draftOf(row);
    const found = locate(doc, input.node_id);
    if (found?.kind !== 'section') throw nodeNotFound();
    doc.zones[found.zone]?.splice(found.index, 1);
    const target = doc.zones[input.zone] ?? [];
    target.splice(Math.min(input.position, target.length), 0, found.section);
    doc.zones[input.zone] = target;
    const { result } = await writeDraft(context, row, doc, {
      fixed: 'structure',
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.move_section',
    });
    return result;
  };

  const removeSection: OperationHandler<typeof storefrontLayoutRemoveSection> = async (
    input,
    context,
  ) => {
    const row = await loadLayout(input.id, { lock: true });
    const doc = draftOf(row);
    const found = locate(doc, input.node_id);
    if (found?.kind === 'section') doc.zones[found.zone]?.splice(found.index, 1);
    else if (found?.kind === 'unplaced') found.section.unplaced?.splice(found.index, 1);
    else throw nodeNotFound();
    const { result } = await writeDraft(context, row, doc, {
      fixed: 'structure',
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.remove_section',
    });
    return result;
  };

  const setSectionLayout: OperationHandler<typeof storefrontLayoutSetSectionLayout> = async (
    input,
    context,
  ) => {
    const row = await loadLayout(input.id, { lock: true });
    const definitions = await definitionsOf(row);
    const doc = draftOf(row);
    const found = locate(doc, input.node_id);
    if (found?.kind !== 'section') throw nodeNotFound();
    const switched = switchSectionLayout(definitions, found.section, input.layout, input.variant);
    const zone = doc.zones[found.zone];
    if (zone) zone[found.index] = switched.section;
    const { result } = await writeDraft(context, row, doc, {
      fixed: 'structure',
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.set_section_layout',
    });
    return { ...result, moved_to_unplaced: switched.moved };
  };

  const setSlotBlock: OperationHandler<typeof storefrontLayoutSetSlotBlock> = async (
    input,
    context,
  ) => {
    const row = await loadLayout(input.id, { lock: true });
    const definitions = await definitionsOf(row);
    const doc = draftOf(row);
    const found = locate(doc, input.section_node_id);
    if (found?.kind !== 'section') throw nodeNotFound('section_node_id');
    const section = found.section;
    const occupant = section.slots[input.slot];
    if (input.unplaced_node_id !== undefined) {
      if (input.type !== undefined) {
        throw new ApiError({
          code: 'INVALID',
          field: 'type',
          details: { reason: 'type_or_unplaced_node_id' },
        });
      }
      const moving = locate(doc, input.unplaced_node_id);
      if (moving?.kind !== 'unplaced') throw nodeNotFound('unplaced_node_id');
      moving.section.unplaced?.splice(moving.index, 1);
      const block =
        input.fields === undefined ? moving.block : { ...moving.block, fields: input.fields };
      if (occupant) section.unplaced = [...(section.unplaced ?? []), occupant];
      section.slots[input.slot] = block;
    } else if (input.type === undefined) {
      throw new ApiError({ code: 'REQUIRED', field: 'type' });
    } else if (input.type === null) {
      Reflect.deleteProperty(section.slots, input.slot);
    } else if (occupant?.type === input.type) {
      if (input.fields !== undefined) occupant.fields = input.fields;
    } else {
      // BR-F27-13: another type is a new node (its translations go with the old one).
      section.slots[input.slot] = {
        type: input.type,
        fields: withFieldDefaults(definitions.blocks[input.type]?.fields, input.fields),
      } as unknown as BlockNode;
    }
    const { result, document } = await writeDraft(context, row, doc, {
      fixed: 'structure',
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.set_slot_block',
    });
    const after = locate(document, section.id);
    const placed = after?.kind === 'section' ? after.section.slots[input.slot] : undefined;
    return { ...result, node_id: placed?.id ?? null };
  };

  const setFields: OperationHandler<typeof storefrontLayoutSetFields> = async (input, context) => {
    const row = await loadLayout(input.id, { lock: true });
    const doc = draftOf(row);
    const found = locate(doc, input.node_id);
    if (!found) throw nodeNotFound();
    const node = found.kind === 'section' ? found.section : found.block;
    const fields = { ...node.fields };
    for (const [key, value] of Object.entries(input.fields)) {
      if (value === null) Reflect.deleteProperty(fields, key);
      else fields[key] = value;
    }
    node.fields = fields;
    const { result } = await writeDraft(context, row, doc, {
      fixed: 'content',
      expectedVersion: input.expected_version,
      operation: 'storefront_layout.set_fields',
    });
    return result;
  };

  // ---- allowed actions, validate ----

  const allowed: OperationHandler<typeof storefrontLayoutAllowedActions> = async (
    input,
    context,
  ) => {
    const row = await loadLayout(input.id);
    await assertChannelRead(context, row);
    const definitions = await definitionsOf(row);
    const doc = row.draft_document as unknown as LayoutDocument;
    if (input.node_id !== undefined && !locate(doc, input.node_id)) throw nodeNotFound();
    let channelOk = true;
    try {
      await assertChannelWrite(context, row.channel_id);
    } catch {
      channelOk = false;
    }
    const write = channelOk && has(context, 'layouts:write');
    const actions = allowedActions({
      layoutId: encodePublicId('lay', row.id),
      version: row.version,
      templateKey: row.template_key,
      document: doc,
      definitions,
      can: {
        write,
        structure: write && has(context, 'layouts:structure'),
        publish: channelOk && has(context, 'layouts:publish'),
        delete: channelOk && has(context, 'layouts:delete'),
      },
      nodeId: input.node_id,
    });
    return {
      ...actions,
      outdated_translations: await outdatedTranslations(row.id, doc, definitions),
    };
  };

  /** The clients with the templates a layout can use, for callers without `layout_definitions:read`. */
  const targets: OperationHandler<typeof storefrontLayoutTargets> = async () => {
    const { storefrontClient: c, layoutDefinitionVersion: v } = schema;
    const rows = await db
      .select({ client: c, definitions: v.definitions })
      .from(c)
      .leftJoin(v, sql`${v.id} = ${c.active_definition_version_id}`)
      .orderBy(c.key);
    return {
      clients: rows.map(({ client, definitions }) => ({
        key: client.key,
        name: client.name,
        channel_ids: client.channel_ids.map((id) => encodePublicId('chn', id)),
        can_preview: client.preview_url_template !== null,
        templates: Object.entries((definitions as unknown as Definitions | null)?.templates ?? {})
          .filter(([, template]) => template.deprecated !== true)
          .map(([key, template]) => ({
            key,
            ...(template.label ? { label: template.label } : {}),
            ...(template.help ? { help: template.help } : {}),
            targets: template.targets,
            custom_keys: template.custom_keys ?? [],
          })),
      })),
    };
  };

  const validate: OperationHandler<typeof storefrontLayoutValidate> = async (input, context) => {
    const row = await loadLayout(input.id);
    await assertChannelRead(context, row);
    const definitions = await definitionsOf(row);
    const previous = row.draft_document as unknown as LayoutDocument;
    const checked = validateDocument(input.draft_document ?? previous, definitions, {
      templateKey: row.template_key,
      targetType: row.target_type,
      phase: input.for_publish === true ? 'publish' : 'write',
      previous,
    });
    const refs = await checkRefs(checked.references);
    const errors = [...checked.issues, ...refs.issues];
    return {
      valid: errors.length === 0,
      errors: errors.map((issue) => presentIssue(issue)),
      warnings: [...checked.warnings, ...refs.warnings].map((issue) => presentIssue(issue)),
      change_class: checked.document ? classifyChange(previous, checked.document) : 'none',
    };
  };

  // ---- delete ----

  const remove: OperationHandler<typeof storefrontLayoutDelete> = async (input, context) => {
    environmentOf(context);
    const row = await loadLayout(input.id, { lock: true });
    await assertChannelWrite(context, row.channel_id);
    const facts = await layoutFacts(row);
    const summary = presentSummary(row, facts);
    await db.delete(schema.storefrontLayout).where(sql`${schema.storefrontLayout.id} = ${row.id}`);
    await deps.assets.remove(row.id);
    await emitEvent({
      type: 'storefront_layout.deleted',
      subject: { id: row.id },
      data: summary,
      actor: actorOf(context),
      ...via(context),
      correlationId: context.requestId,
    });
    await audit(context, 'storefront_layout.delete', 'delete', row, null, facts.clientKey);
    return { id: summary.id };
  };

  return {
    list,
    get,
    create,
    update,
    addSection,
    moveSection,
    removeSection,
    setSectionLayout,
    setSlotBlock,
    setFields,
    allowed,
    targets,
    validate,
    remove,
    /** Shared with the publish and revision operations (F27.4). */
    core: {
      environmentOf,
      assertChannelWrite,
      assertChannelRead,
      audit,
      actorOf,
      via,
      checkRefs,
      assetIds,
      writeDraft,
      resolveLayoutChannel,
    },
  };
}

export type LayoutCore = ReturnType<typeof storefrontLayoutHandlers>['core'];
