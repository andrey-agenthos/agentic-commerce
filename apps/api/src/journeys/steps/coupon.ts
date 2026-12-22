// The `issue_coupon` step (§8.7.3): a personal code from F13 `voucher.issue_personal_code`, with
// the step's key as `issue_reference` so that a repeat returns the same code (BR-F19-59).
import {
  ApiError,
  encodePublicId,
  voucherCodeList,
  voucherGet,
  voucherIssuePersonalCode,
  type IssueCouponConfig,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { CustomerDirectory } from '../../automations/ports.js';
import type { OperationHandlers } from '../../gateway/handlers.js';
import { invoke } from '../../gateway/invoke.js';
import { withPermissions } from '../facts.js';
import { environmentContext } from '../subjects.js';
import type { CouponValue, StepHandler } from './types.js';

const DAY_MS = 24 * 3600 * 1000;
/** Refusals of F13 that the merchant's `failure` path answers, not a retry. */
const REFUSED = new Set([400, 404, 409, 422]);

/** Why a code can no longer be shown to a customer, or null (BR-F19-169). */
export async function codeProblem(
  handlers: OperationHandlers,
  organizationId: string,
  environmentId: string,
  coupon: Pick<CouponValue, 'voucher_id' | 'voucher_code_id' | 'code'>,
): Promise<'coupon_used' | 'coupon_expired' | 'coupon_inactive' | null> {
  const context = withPermissions(
    await environmentContext(organizationId, environmentId),
    'discounts:read',
  );
  const found = await invoke(
    handlers,
    voucherCodeList,
    { voucher_id: coupon.voucher_id, search: coupon.code },
    context,
  );
  const code = found.items.find((item) => item.id === coupon.voucher_code_id);
  if (!code) return 'coupon_inactive';
  // F13's derived state: it decides what a shopper may still redeem.
  if (code.state === 'used_up') return 'coupon_used';
  if (code.state === 'expired') return 'coupon_expired';
  return code.state === 'available' ? null : 'coupon_inactive';
}

export function couponStep(
  handlers: OperationHandlers,
  customers: Pick<CustomerDirectory, 'byId'>,
): StepHandler {
  return async (input) => {
    const config = input.node.config as IssueCouponConfig;
    // BR-F19-168: a code of an earlier enrollment of this customer in this automation. The
    // enrollment itself does not count, so a repeat of the step gets its own code back.
    if (config.min_days_between_codes && !input.is_test) {
      const since = new Date(Date.parse(input.now) - config.min_days_between_codes * DAY_MS);
      const earlier = await db.execute(sql`
        select 1 from journey_step_execution s
          join journey_enrollment e on e.id = s.enrollment_id
         where e.journey_id = ${input.journey.id}::uuid
           and e.customer_id = ${input.customer_id}::uuid
           and e.id <> ${input.enrollment_id}::uuid and not e.is_test
           and s.node_type = 'issue_coupon' and s.outcome_port = 'next'
           and s.started_at > ${since}
         limit 1`);
      if (earlier.rows.length > 0) return { port: 'limited' };
    }
    const context = withPermissions(
      await environmentContext(input.organization_id, input.environment_id),
      'discounts:read',
      'discounts:issue_codes',
    );
    try {
      const voucher = await invoke(handlers, voucherGet, { id: config.voucher_id }, context);
      // Assigned to the email too, so that a shopper who types it on another device can use the
      // code without signing in (AC-F19-97).
      const customer = await customers.byId(input.environment_id, input.customer_id);
      const issued = await invoke(
        handlers,
        voucherIssuePersonalCode,
        {
          id: voucher.id,
          customer_id: encodePublicId('cus', input.customer_id),
          ...(customer?.email ? { email: customer.email } : {}),
          issue_reference: input.key,
          overrides: { validity_days: config.validity_days },
        },
        context,
      );
      const coupon: CouponValue = {
        code: issued.code,
        voucher_id: voucher.id,
        voucher_code_id: issued.voucher_code_id,
        expires_at: issued.expires_at,
        value_display:
          voucher.reward_value === null
            ? null
            : voucher.reward_value_type === 'percentage'
              ? `${Number(voucher.reward_value)}%`
              : voucher.reward_value,
      };
      return { port: 'next', coupon, output: { code: issued.code } };
    } catch (error) {
      if (error instanceof ApiError && REFUSED.has(error.status)) {
        return { port: 'failure', skip_reason: error.items[0]?.code ?? 'refused' };
      }
      throw error;
    }
  };
}
