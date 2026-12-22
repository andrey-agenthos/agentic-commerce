// The last check before an automation's message leaves (it may have waited for sending hours or a
// retry): the automation, the enrollment, the cart or order and the codes it shows.
import { db, eq, schema } from '@commerce/db';
import type { SendGuard } from '../automations/sending.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import type { JourneyExecutor } from './executor.js';
import { codeProblem } from './steps/coupon.js';
import type { CouponValue, StepContext } from './steps/types.js';
import type { SubjectReader } from './subjects.js';

const PAUSED_RETRY_MS = 5 * 60 * 1000;

export function journeySendGuard(deps: {
  handlers: OperationHandlers;
  subjects: SubjectReader;
  executor: JourneyExecutor;
  now: () => Date;
}): SendGuard {
  return async (row, environment) => {
    if (!row.enrollment_id || !row.journey_id) return null;
    const [found] = await db
      .select({ enrollment: schema.journeyEnrollment, journey: schema.journey })
      .from(schema.journeyEnrollment)
      .innerJoin(schema.journey, eq(schema.journey.id, schema.journeyEnrollment.journey_id))
      .where(eq(schema.journeyEnrollment.id, row.enrollment_id))
      .limit(1);
    if (!found) return { drop: 'skip_condition', detail: { why: 'enrollment_missing' } };
    const { enrollment, journey } = found;
    // A finished run keeps its last message; a run that was taken out does not (BR-F19-45).
    if (enrollment.status === 'exited') {
      return { drop: 'skip_condition', detail: { why: enrollment.exit_reason ?? 'exited' } };
    }
    if (journey.status === 'paused') {
      return { defer: new Date(deps.now().getTime() + PAUSED_RETRY_MS), why: 'journey_paused' };
    }
    const subject = await deps.subjects.read(
      environment.organizationId,
      environment.id,
      enrollment.context as unknown as StepContext,
    );
    if (subject.gone) {
      if (enrollment.status === 'active' || enrollment.status === 'waiting') {
        await deps.executor.exit(
          {
            organizationId: environment.organizationId,
            environmentId: environment.id,
            enrollmentId: enrollment.id,
          },
          { reason: 'exit_condition', detail: { subject: subject.gone } },
        );
      }
      return { drop: 'skip_condition', detail: { why: subject.gone } };
    }
    const check = row.render_data['send_check'] as { coupons?: CouponValue[] } | undefined;
    for (const coupon of check?.coupons ?? []) {
      const problem = await codeProblem(
        deps.handlers,
        environment.organizationId,
        environment.id,
        coupon,
      );
      if (problem) return { drop: 'skip_condition', detail: { why: problem } };
    }
    return null;
  };
}
