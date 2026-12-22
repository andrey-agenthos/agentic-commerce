// F19 §9.4 journey operations (slice F19.13 part 1): create, settings, draft, validate, publish
// and the status changes of §7.1.
import { createHash } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  emptyGraph,
  journeyError,
  type journeyArchive,
  type journeyCreate,
  type journeyDraftGet,
  type journeyDraftSave,
  type journeyGet,
  type journeyList,
  type journeyPause,
  type journeyPublish,
  type journeyResume,
  type journeyStop,
  type journeyUpdate,
  type journeyValidate,
  resolveList,
  type ExitCondition,
  type JourneyDefinition,
  type JourneyValidation,
  type Operation,
  type TriggerConfig,
  TriggerConfigSchema,
} from '@commerce/contracts';
import type { z } from 'zod';
import { db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { inOrder, likeTerm, pageIds } from '../automations/list.js';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { validateDefinition, type FactSources } from './facts.js';
import { presentJourney, presentVersion, type JourneyRow, type VersionRow } from './present.js';

const LIST_COLUMNS: FilterColumns = { status: { expr: sql`status`, type: 'text' } };

/** What a status change does to the people already in an automation (the engine side). */

export interface EnrollmentControl {
  exitAll(
    context: OperationContext,
    journeyId: string,
    reason: 'journey_stopped' | 'version_migration',
  ): Promise<void>;
  resumeAll(context: OperationContext, journeyId: string): Promise<void>;
  /** `include_current_members` of a segment trigger, when the automation goes live. */
  enterCurrentMembers(context: OperationContext, journeyId: string): Promise<void>;
}

type In<O extends Operation> = z.output<O['input']>;

export type DefinitionDependencies = FactSources & {
  audit: AuditWriter;
  now: () => Date;
  control: EnrollmentControl;
  /** After a publish; the ready-made automations set up what they need to run. */
  onTurnedOn?: (journey: JourneyRow, context: OperationContext) => Promise<void>;
};

function requirePublish(context: OperationContext): void {
  if (!context.principal.permissions.has('automations:publish')) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      details: { required: ['automations:publish'] },
    });
  }
}

export async function findJourney(ref: string, lock = false): Promise<JourneyRow> {
  const id = decodePublicId('jrn', ref);
  if (!id) throw notFound('id');
  const query = db.select().from(schema.journey).where(eq(schema.journey.id, id)).limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

export async function versionRow(id: string | null): Promise<VersionRow | null> {
  if (!id) return null;
  const [row] = await db
    .select()
    .from(schema.journeyVersion)
    .where(eq(schema.journeyVersion.id, id))
    .limit(1);
  return row ?? null;
}

function topicUuid(ref: string | null | undefined): string | null | undefined {
  if (ref === undefined || ref === null) return ref;
  const id = decodePublicId('stp', ref);
  if (!id) throw invalid('default_topic_id', 'unknown');
  return id;
}

export function definitionOf(journey: JourneyRow, version: VersionRow) {
  const definition: JourneyDefinition & {
    re_entry_policy: string;
    re_entry_cooldown_seconds: number | null;
  } = {
    trigger_config: version.trigger_config as TriggerConfig,
    entry_filter: version.entry_filter as JourneyDefinition['entry_filter'],
    exit_conditions: version.exit_conditions as ExitCondition[],
    goal: version.goal as JourneyDefinition['goal'],
    graph: version.graph as JourneyDefinition['graph'],
    message_class: journey.message_class as 'marketing' | 'transactional',
    default_topic_id: journey.default_topic_id,
    re_entry_policy: version.re_entry_policy,
    re_entry_cooldown_seconds: version.re_entry_cooldown_seconds,
  };
  return definition;
}

const graphHash = (graph: unknown) => createHash('sha256').update(canonical(graph)).digest('hex');

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function definitionHandlers(deps: DefinitionDependencies) {
  const present = async (row: JourneyRow) => {
    const active = await versionRow(row.active_version_id);
    return presentJourney(row, active?.version_number ?? null);
  };

  const audit = (
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'execute',
    before: JourneyRow | null,
    after: JourneyRow,
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'journey', id: after.id, display: after.name },
      before,
      after,
    });

  async function update(
    context: OperationContext,
    row: JourneyRow,
    values: Partial<typeof schema.journey.$inferInsert>,
  ): Promise<JourneyRow> {
    const [next] = await db
      .update(schema.journey)
      .set({
        ...values,
        version: row.version + 1,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.journey.id, row.id))
      .returning();
    if (!next) throw new Error('The journey row vanished.');
    return next;
  }

  async function setStatus(
    context: OperationContext,
    row: JourneyRow,
    status: string,
    values: Partial<typeof schema.journey.$inferInsert>,
    operation: string,
  ): Promise<JourneyRow> {
    const next = await update(context, row, { ...values, status });
    await audit(context, operation, 'execute', row, next);
    await emit(context, 'journey.status_changed', next.id, {
      journey_id: presentJourney(next, null).id,
      old_status: row.status,
      new_status: status,
    });
    return next;
  }

  const stateError = (row: JourneyRow) =>
    new ApiError({ code: 'STATE_TRANSITION', details: { status: row.status } });

  async function draftOf(journey: JourneyRow): Promise<VersionRow> {
    const version = await versionRow(journey.draft_version_id ?? journey.active_version_id);
    if (!version) throw notFound('id');
    return version;
  }

  async function validate(
    context: OperationContext,
    journey: JourneyRow,
    version: VersionRow,
  ): Promise<JourneyValidation> {
    return validateDefinition(deps, context, definitionOf(journey, version));
  }

  return {
    list: async (input: In<typeof journeyList>, context: OperationContext) => {
      const environment = environmentOf(context);
      const list = resolveList(input, {
        filters: { status: ['eq', 'in'] },
        sortable: ['created_at', 'name'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      // Archived ones show only to a caller that asks for a status.
      const asksStatus = input.status !== undefined || input.filter !== undefined;
      const where = sql`environment_id = ${environment.id}
        and ${asksStatus ? sql`true` : sql`status <> 'archived'`}
        and ${input.status ? sql`status = ${input.status}` : sql`true`}
        and ${predicateToSql(list.filter, LIST_COLUMNS)}
        and ${input.trigger_type ? sql`trigger_type = ${input.trigger_type}` : sql`true`}
        and ${input.search ? sql`name ilike ${likeTerm(input.search)}` : sql`true`}`;
      const page = await pageIds(context, {
        op: 'journey.list',
        table: sql`journey`,
        list,
        columns: { created_at: sql`created_at`, name: sql`name`, id: sql`id` },
        where,
        filter: [
          input.status ?? null,
          input.trigger_type ?? null,
          input.search ?? null,
          input.filter ?? null,
        ],
      });
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from journey where ${where}`,
        );
        total = counted.rows[0]?.n ?? 0;
      }
      const rows = page.ids.length
        ? await db.select().from(schema.journey).where(inArray(schema.journey.id, page.ids))
        : [];
      const running = page.ids.length
        ? await db.execute<{ journey_id: string; n: number }>(sql`
            select journey_id, count(*)::int as n from journey_enrollment
             where journey_id in (${sql.join(
               page.ids.map((id) => sql`${id}::uuid`),
               sql`, `,
             )})
               and status in ('active', 'waiting') and not is_test
             group by journey_id`)
        : { rows: [] };
      const counts = new Map(running.rows.map((row) => [row.journey_id, row.n]));
      const items = [];
      for (const row of inOrder(page.ids, rows)) {
        const version = await versionRow(row.active_version_id ?? row.draft_version_id);
        items.push({
          ...(await present(row)),
          in_progress: counts.get(row.id) ?? 0,
          ...(version ? { starts_when: TriggerConfigSchema.parse(version.trigger_config) } : {}),
        });
      }
      return {
        items,
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    },

    get: async (input: In<typeof journeyGet>) => {
      const row = await findJourney(input.id);
      const active = await versionRow(row.active_version_id);
      return {
        ...presentJourney(row, active?.version_number ?? null),
        active_version: active ? presentVersion(active) : null,
        layout: row.layout,
      };
    },

    create: async (input: In<typeof journeyCreate>, context: OperationContext) => {
      environmentOf(context);
      const messageClass = input.message_class ?? 'marketing';
      if (messageClass === 'transactional') {
        requirePublish(context);
        if (!input.transactional_justification) {
          throw invalid('transactional_justification', 'required');
        }
      }
      const actor = context.principal.actor;
      const stamp = {
        created_by_type: actor.type as JourneyRow['created_by_type'],
        created_by_id: actor.id,
      };
      const id = newId();
      const versionId = newId();
      await db.insert(schema.journey).values({
        ...stamp,
        id,
        name: input.name,
        description: input.description ?? null,
        trigger_type: input.trigger_config.type,
        message_class: messageClass,
        transactional_justification: input.transactional_justification ?? null,
        priority: input.priority ?? 50,
        default_topic_id: topicUuid(input.default_topic_id) ?? null,
        draft_version_id: versionId,
      });
      const graph = emptyGraph();
      const exits: ExitCondition[] =
        messageClass === 'marketing' && input.exit_on_order
          ? [{ type: 'event', event: 'order.created', where: [] }]
          : [];
      await db.insert(schema.journeyVersion).values({
        ...stamp,
        id: versionId,
        journey_id: id,
        version_number: 1,
        trigger_type: input.trigger_config.type,
        trigger_config: input.trigger_config,
        exit_conditions: exits,
        graph,
        graph_hash: graphHash(graph),
      });
      const [row] = await db.select().from(schema.journey).where(eq(schema.journey.id, id));
      if (!row) throw new Error('The journey was not created.');
      await audit(context, 'journey.create', 'create', null, row);
      return presentJourney(row, null);
    },

    update: async (input: In<typeof journeyUpdate>, context: OperationContext) => {
      const row = await findJourney(input.id, true);
      // BR-F19-166: a change to something that has been live needs the publish permission.
      // Moving cards on the canvas changes nothing that runs, so it is not such a change.
      const { layout } = input;
      const layoutOnly =
        layout !== undefined &&
        Object.entries(input).every(
          ([field, value]) =>
            value === undefined || ['id', 'expected_version', 'layout'].includes(field),
        );
      if (row.status !== 'draft' && !layoutOnly) requirePublish(context);
      if (row.status === 'stopped' || row.status === 'archived') {
        throw journeyError('JOURNEY_NOT_EDITABLE');
      }
      if (input.expected_version !== undefined && input.expected_version !== row.version) {
        throw new ApiError({ code: 'CONFLICT', details: { version: row.version } });
      }
      const messageClass = input.message_class ?? row.message_class;
      const justification =
        input.transactional_justification === undefined
          ? row.transactional_justification
          : input.transactional_justification;
      if (input.message_class === 'transactional') requirePublish(context);
      if (messageClass === 'transactional' && !justification) {
        throw invalid('transactional_justification', 'required');
      }
      const topic = topicUuid(input.default_topic_id);
      const next = await update(context, row, {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(topic === undefined ? {} : { default_topic_id: topic }),
        ...(layout === undefined ? {} : { layout }),
        message_class: messageClass,
        transactional_justification: justification,
      });
      await audit(context, 'journey.update', 'update', row, next);
      return present(next);
    },

    draftGet: async (input: In<typeof journeyDraftGet>) => {
      return presentVersion(await draftOf(await findJourney(input.id)));
    },

    draftSave: async (input: In<typeof journeyDraftSave>, context: OperationContext) => {
      const journey = await findJourney(input.id, true);
      if (journey.status === 'stopped' || journey.status === 'archived') {
        throw journeyError('JOURNEY_NOT_EDITABLE');
      }
      const base = await draftOf(journey);
      if (input.expected_version !== undefined && input.expected_version !== base.version) {
        throw new ApiError({ code: 'CONFLICT', details: { version: base.version } });
      }
      const merged: VersionRow = {
        ...base,
        trigger_config: input.trigger_config ?? base.trigger_config,
        entry_filter: input.entry_filter === undefined ? base.entry_filter : input.entry_filter,
        re_entry_policy: input.re_entry_policy ?? base.re_entry_policy,
        re_entry_cooldown_seconds:
          input.re_entry_cooldown_seconds === undefined
            ? base.re_entry_cooldown_seconds
            : input.re_entry_cooldown_seconds,
        concurrency_key:
          input.concurrency_key === undefined ? base.concurrency_key : input.concurrency_key,
        concurrency_conflict: input.concurrency_conflict ?? base.concurrency_conflict,
        exit_conditions: input.exit_conditions ?? base.exit_conditions,
        goal: input.goal === undefined ? base.goal : input.goal,
        graph: input.graph ?? base.graph,
      };
      const trigger = merged.trigger_config as TriggerConfig;
      const validation = await validate(context, journey, merged);
      const fields = {
        trigger_type: trigger.type,
        trigger_config: merged.trigger_config,
        entry_filter: merged.entry_filter,
        re_entry_policy: merged.re_entry_policy,
        re_entry_cooldown_seconds: merged.re_entry_cooldown_seconds,
        concurrency_key: merged.concurrency_key,
        concurrency_conflict: merged.concurrency_conflict,
        exit_conditions: merged.exit_conditions,
        goal: merged.goal,
        graph: merged.graph,
        graph_hash: graphHash(merged.graph),
        validation,
      };
      const actor = context.principal.actor;
      const stamp = {
        updated_by_type: actor.type as JourneyRow['updated_by_type'],
        updated_by_id: actor.id,
      };
      let saved: VersionRow;
      if (journey.draft_version_id) {
        [saved] = (await db
          .update(schema.journeyVersion)
          .set({ ...fields, ...stamp, version: base.version + 1 })
          .where(eq(schema.journeyVersion.id, base.id))
          .returning()) as [VersionRow];
      } else {
        const [latest] = await db
          .select({ n: sql<number>`max(${schema.journeyVersion.version_number})::int` })
          .from(schema.journeyVersion)
          .where(eq(schema.journeyVersion.journey_id, journey.id));
        [saved] = (await db
          .insert(schema.journeyVersion)
          .values({
            ...fields,
            ...stamp,
            id: newId(),
            journey_id: journey.id,
            version_number: (latest?.n ?? 0) + 1,
          })
          .returning()) as [VersionRow];
      }
      const next = await update(context, journey, {
        draft_version_id: saved.id,
        // The list filter shows the trigger of what is live, else of the draft.
        ...(journey.active_version_id ? {} : { trigger_type: trigger.type }),
      });
      await audit(context, 'journey.draft_save', 'update', journey, next);
      return presentVersion(saved);
    },

    validate: async (input: In<typeof journeyValidate>, context: OperationContext) => {
      const journey = await findJourney(input.id);
      return validate(context, journey, await draftOf(journey));
    },

    publish: async (input: In<typeof journeyPublish>, context: OperationContext) => {
      const journey = await findJourney(input.id, true);
      if (journey.status === 'stopped' || journey.status === 'archived') throw stateError(journey);
      const draft = await versionRow(journey.draft_version_id);
      if (!draft) throw journeyError('JOURNEY_NO_DRAFT');
      const validation = await validate(context, journey, draft);
      if (validation.errors.length > 0) {
        throw journeyError('JOURNEY_VALIDATION_FAILED', undefined, {
          errors: validation.errors,
          warnings: validation.warnings,
        });
      }
      const now = deps.now();
      const actor = context.principal.actor;
      if (journey.active_version_id) {
        await db
          .update(schema.journeyVersion)
          .set({ status: 'superseded' })
          .where(eq(schema.journeyVersion.id, journey.active_version_id));
      }
      await db
        .update(schema.journeyVersion)
        .set({
          status: 'published',
          validation,
          migration_policy: input.migration_policy,
          change_note: input.change_note ?? null,
          published_at: now,
          published_by_type: actor.type,
          published_by_id: actor.id,
          version: draft.version + 1,
        })
        .where(eq(schema.journeyVersion.id, draft.id));
      if (input.migration_policy === 'exit_all') {
        await deps.control.exitAll(context, journey.id, 'version_migration');
      }
      const status = journey.status === 'paused' ? 'paused' : 'active';
      const values = {
        active_version_id: draft.id,
        draft_version_id: null,
        trigger_type: draft.trigger_type,
        activated_at: journey.activated_at ?? now,
      };
      const next =
        status === journey.status
          ? await update(context, journey, values)
          : await setStatus(context, journey, status, values, 'journey.publish');
      if (status === journey.status) {
        await audit(context, 'journey.publish', 'execute', journey, next);
      }
      await emit(context, 'journey.version.published', next.id, {
        journey_id: presentJourney(next, null).id,
        version_number: draft.version_number,
      });
      const trigger = draft.trigger_config as TriggerConfig;
      if (trigger.type === 'segment_entered' && trigger.include_current_members) {
        await deps.control.enterCurrentMembers(context, next.id);
      }
      await deps.onTurnedOn?.(next, context);
      return presentJourney(next, draft.version_number);
    },

    pause: async (input: In<typeof journeyPause>, context: OperationContext) => {
      const row = await findJourney(input.id, true);
      if (row.status !== 'active') throw stateError(row);
      return present(
        await setStatus(context, row, 'paused', { paused_at: deps.now() }, 'journey.pause'),
      );
    },

    resume: async (input: In<typeof journeyResume>, context: OperationContext) => {
      const row = await findJourney(input.id, true);
      if (row.status !== 'paused') throw stateError(row);
      const next = await setStatus(context, row, 'active', { paused_at: null }, 'journey.resume');
      await deps.control.resumeAll(context, row.id);
      return present(next);
    },

    stop: async (input: In<typeof journeyStop>, context: OperationContext) => {
      const row = await findJourney(input.id, true);
      if (row.status !== 'active' && row.status !== 'paused') throw stateError(row);
      const next = await setStatus(
        context,
        row,
        'stopped',
        { stopped_at: deps.now(), paused_at: null },
        'journey.stop',
      );
      if (input.mode === 'exit_all') {
        await deps.control.exitAll(context, row.id, 'journey_stopped');
      } else if (row.status === 'paused') {
        // Letting people finish a paused automation means they continue now.
        await deps.control.resumeAll(context, row.id);
      }
      return present(next);
    },

    archive: async (input: In<typeof journeyArchive>, context: OperationContext) => {
      const row = await findJourney(input.id, true);
      if (row.status !== 'draft' && row.status !== 'stopped') throw stateError(row);
      return present(
        await setStatus(context, row, 'archived', { archived_at: deps.now() }, 'journey.archive'),
      );
    },
  };
}
