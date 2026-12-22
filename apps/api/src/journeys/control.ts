// What publishing, stopping and resuming do to the people already in an automation.
import { environmentOf } from '../attributes/support.js';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { EnrollmentControl } from './definition.handlers.js';
import type { ExecutionRef, JourneyExecutor } from './executor.js';
import type { AudienceEntrySource } from './ports.js';
import { deterministicId, recordSignal } from './router.js';

export function enrollmentControl(deps: {
  executor: JourneyExecutor;
  audiences: AudienceEntrySource;
  now: () => Date;
}): EnrollmentControl {
  const refs = async (
    context: OperationContext,
    where: ReturnType<typeof sql>,
  ): Promise<ExecutionRef[]> => {
    const environment = environmentOf(context);
    const found = await db.execute<{ id: string }>(
      sql`select id from journey_enrollment where ${where} for update`,
    );
    return found.rows.map((row) => ({
      organizationId: environment.organizationId,
      environmentId: environment.id,
      enrollmentId: row.id,
    }));
  };
  return {
    async exitAll(context, journeyId, reason) {
      const running = await refs(
        context,
        sql`journey_id = ${journeyId}::uuid and status in ('active', 'waiting')`,
      );
      for (const ref of running) await deps.executor.exit(ref, { reason });
    },
    async resumeAll(context, journeyId) {
      const paused = await refs(
        context,
        sql`journey_id = ${journeyId}::uuid and status = 'waiting'
            and waiting_for ->> 'type' = 'paused'`,
      );
      for (const ref of paused) await deps.executor.resume(ref);
    },
    async enterCurrentMembers(context, journeyId) {
      const environment = environmentOf(context);
      const [row] = await db
        .select({ version: schema.journeyVersion })
        .from(schema.journey)
        .innerJoin(
          schema.journeyVersion,
          eq(schema.journeyVersion.id, schema.journey.active_version_id),
        )
        .where(eq(schema.journey.id, journeyId))
        .limit(1);
      const trigger = row?.version.trigger_config as { segment_id?: string } | undefined;
      if (!row || !trigger?.segment_id) return;
      const members = await deps.audiences.currentMembers(environment.id, trigger.segment_id);
      for (const customerId of members) {
        await recordSignal(
          { organizationId: environment.organizationId, environmentId: environment.id },
          {
            event_id: deterministicId(journeyId, row.version.id, customerId),
            event_type: 'segment.entered',
            subject_type: 'customer',
            subject_id: customerId,
            channel_id: null,
            data: {
              segment_id: trigger.segment_id,
              customer_id: customerId,
              only_journey_id: journeyId,
            },
            occurred_at: deps.now().toISOString(),
          },
        );
      }
    },
  };
}
