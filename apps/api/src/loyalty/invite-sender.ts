import { db } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { dispatchNotification } from '../automations/notifications.js';
import type { AutomationDependencies } from '../automations/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { ReferralInvitation, ReferralInviteSender } from './ports.js';

// F20.11 the F19 side of referral invitations: the transactional notification
// `referral.invitation`, dispatched in-process (no event carries the friend's address). F19's
// dispatch job sends the queued message.

export class F19ReferralInviteSender implements ReferralInviteSender {
  constructor(private readonly deps: AutomationDependencies) {}

  async send(context: OperationContext, invitation: ReferralInvitation): Promise<void> {
    const { reward } = invitation;
    await db.transaction(() =>
      dispatchNotification(
        this.deps,
        null,
        environmentOf(context),
        {
          key: 'referral.invitation',
          eventId: invitation.id,
          recipient: { email: invitation.email },
          data: {
            trigger: {
              referrer_name: invitation.referrerName,
              message: invitation.message,
              invite_url: invitation.inviteUrl,
              reward_type: reward.type,
              reward_amount: reward.amount?.amount ?? null,
              reward_currency: reward.amount?.currency ?? null,
              reward_points: reward.points,
            },
          },
          salesChannelId: invitation.channelId,
          locale: invitation.locale,
        },
        context,
      ),
    );
  }
}
