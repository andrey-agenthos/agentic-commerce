import { ApiError } from '@commerce/contracts';
import { seatCount } from './queries.js';
import type { MemberDeps } from './support.js';

/**
 * F02 §8.14: `staff_seats.max` against active members plus pending unexpired invitations
 * (BR-F02-24). Suspended members and support impersonation do not count. Runs under the
 * organization row lock, which takes the place of the advisory lock of the F03 contract.
 */
export async function checkSeats(
  deps: MemberDeps,
  organizationId: string,
  delta: number,
): Promise<void> {
  const limit = await deps.entitlements.limit(organizationId, 'staff_seats.max');
  if (limit === null) return;
  const used = await seatCount(deps.now());
  const current = used.members + used.invitations;
  if (current + delta > limit) {
    throw new ApiError(
      {
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { entitlement_key: 'staff_seats.max', limit, current, requested: delta },
      },
      { status: 402 },
    );
  }
}
