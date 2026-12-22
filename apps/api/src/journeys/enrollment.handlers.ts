// F19 §9.4 the read side of enrollments and `enrollment.exit`. Screens read only the business
// tables (EP-5); ending a run goes through the executor port (EP-3).
import {
  decodePublicId,
  encodePublicId,
  journeyError,
  resolveList,
  type enrollmentExit,
  type enrollmentGet,
  type enrollmentList,
  type journeyStats,
  type Operation,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { inOrder, pageIds } from '../automations/list.js';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { findJourney, versionRow } from './definition.handlers.js';
import type { JourneyExecutor } from './executor.js';
import { presentEnrollment, type EnrollmentRow, type StepRow } from './present.js';

type In<O extends Operation> = z.output<O['input']>;

export type EnrollmentDependencies = { audit: AuditWriter; executor: JourneyExecutor };

async function findEnrollment(ref: string): Promise<EnrollmentRow> {
  const id = decodePublicId('enr', ref);
  if (!id) throw notFound('id');
  const [row] = await db
    .select()
    .from(schema.journeyEnrollment)
    .where(eq(schema.journeyEnrollment.id, id))
    .limit(1);
  if (!row) throw notFound('id');
  return row;
}

async function versionNumbers(rows: EnrollmentRow[]): Promise<Map<string, number>> {
  const ids = [...new Set(rows.map((row) => row.journey_version_id))];
  if (ids.length === 0) return new Map();
  const versions = await db
    .select({ id: schema.journeyVersion.id, n: schema.journeyVersion.version_number })
    .from(schema.journeyVersion)
    .where(inArray(schema.journeyVersion.id, ids));
  return new Map(versions.map((version) => [version.id, version.n]));
}

async function presentOne(row: EnrollmentRow) {
  return presentEnrollment(row, (await versionNumbers([row])).get(row.journey_version_id) ?? 0);
}

const presentStep = (row: StepRow) => ({
  node_id: row.node_id,
  node_type: row.node_type,
  visit_no: row.visit_no,
  status: row.status as 'waiting',
  outcome_port: row.outcome_port,
  skip_reason: row.skip_reason,
  error_code: row.error_code,
  output: row.output,
  started_at: row.started_at.toISOString(),
  finished_at: row.finished_at?.toISOString() ?? null,
});

export function enrollmentHandlers(deps: EnrollmentDependencies) {
  return {
    list: async (input: In<typeof enrollmentList>, context: OperationContext) => {
      const environment = environmentOf(context);
      const list = resolveList(input, {
        sortable: ['entered_at'],
        defaultSort: [{ field: 'entered_at', direction: 'desc' }],
      });
      const journey = await findJourney(input.journey_id);
      const customer = input.customer_id ? decodePublicId('cus', input.customer_id) : undefined;
      if (input.customer_id && !customer) throw invalid('customer_id', 'unknown');
      const page = await pageIds(context, {
        op: 'enrollment.list',
        table: sql`journey_enrollment`,
        list,
        columns: { entered_at: sql`entered_at`, id: sql`id` },
        where: sql`environment_id = ${environment.id} and journey_id = ${journey.id}
          and ${input.status ? sql`status = ${input.status}` : sql`true`}
          and ${customer ? sql`customer_id = ${customer}` : sql`true`}
          and ${input.node_id ? sql`current_node_id = ${input.node_id}` : sql`true`}`,
        filter: [journey.id, input.status ?? null, customer ?? null, input.node_id ?? null],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.journeyEnrollment)
            .where(inArray(schema.journeyEnrollment.id, page.ids))
        : [];
      const numbers = await versionNumbers(rows);
      return {
        items: inOrder(page.ids, rows).map((row) =>
          presentEnrollment(row, numbers.get(row.journey_version_id) ?? 0),
        ),
        page_info: page.page_info,
      };
    },

    get: async (input: In<typeof enrollmentGet>) => {
      const row = await findEnrollment(input.id);
      const steps = await db
        .select()
        .from(schema.journeyStepExecution)
        .where(eq(schema.journeyStepExecution.enrollment_id, row.id))
        .orderBy(schema.journeyStepExecution.started_at, schema.journeyStepExecution.id);
      return { ...(await presentOne(row)), steps: steps.map(presentStep) };
    },

    exit: async (input: In<typeof enrollmentExit>, context: OperationContext) => {
      const environment = environmentOf(context);
      const row = await findEnrollment(input.id);
      if (row.status !== 'active' && row.status !== 'waiting') {
        throw journeyError('ENROLLMENT_NOT_ACTIVE');
      }
      await deps.executor.exit(
        {
          organizationId: environment.organizationId,
          environmentId: environment.id,
          enrollmentId: row.id,
        },
        {
          reason: 'manual',
          ...(input.reason_note ? { detail: { note: input.reason_note } } : {}),
        },
      );
      await writeAudit(deps.audit, context, {
        operation: 'enrollment.exit',
        action: 'execute',
        resource: { type: 'journey_enrollment', id: row.id },
      });
      return presentOne(await findEnrollment(input.id));
    },

    stats: async (input: In<typeof journeyStats>) => {
      const journey = await findJourney(input.id);
      let version = await versionRow(journey.active_version_id);
      if (input.version_number !== undefined) {
        const [asked] = await db
          .select()
          .from(schema.journeyVersion)
          .where(
            sql`${schema.journeyVersion.journey_id} = ${journey.id} and ${schema.journeyVersion.version_number} = ${input.version_number}`,
          )
          .limit(1);
        if (!asked) throw notFound('version_number');
        version = asked;
      }
      const counted = await db.execute<{
        status: string;
        exit_reason: string | null;
        n: number;
        converted: number;
      }>(sql`
        select status, exit_reason, count(*)::int as n,
               count(converted_at)::int as converted
          from journey_enrollment
         where journey_id = ${journey.id} and not is_test
         group by status, exit_reason`);
      const total = {
        entered: 0,
        in_progress: 0,
        completed: 0,
        exited: 0,
        failed: 0,
        converted: 0,
      };
      const reasons: Record<string, number> = {};
      for (const row of counted.rows) {
        total.entered += row.n;
        total.converted += row.converted;
        if (row.status === 'active' || row.status === 'waiting') total.in_progress += row.n;
        else total[row.status as 'completed' | 'exited' | 'failed'] += row.n;
        if (row.exit_reason) reasons[row.exit_reason] = (reasons[row.exit_reason] ?? 0) + row.n;
      }
      const steps = version
        ? await db
            .select()
            .from(schema.journeyNodeStat)
            .where(eq(schema.journeyNodeStat.journey_version_id, version.id))
        : [];
      return {
        journey_id: encodePublicId('jny', journey.id),
        version_number: version?.version_number ?? null,
        ...total,
        exit_reasons: reasons,
        entry_rejections: journey.entry_stats,
        steps: steps.map((step) => ({
          node_id: step.node_id,
          entered: step.entered,
          completed: step.completed,
          waiting_now: step.waiting_now,
          skipped: step.skipped,
          failed: step.failed,
          exited_here: step.exited_here,
        })),
      };
    },
  };
}
