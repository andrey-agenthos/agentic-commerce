// The `send_email` step (§8.7.1): the message goes through the F19.11 pipeline, once per step
// execution. The cart or order is checked again first (BR-F19-54, 160).
import { decodePublicId, type SendEmailConfig } from '@commerce/contracts';
import type { AutomationDependencies } from '../../automations/ports.js';
import { marketingConsentGiven } from '../../automations/consent.js';
import { enqueueMessage, systemActor } from '../../automations/sending.js';
import { findTemplate, publishedVersionOf } from '../../automations/templates.js';
import type { OperationHandlers } from '../../gateway/handlers.js';
import type { SubjectReader } from '../subjects.js';
import { codeProblem } from './coupon.js';
import type { CouponValue, StepContext, StepHandler } from './types.js';

/**
 * The codes the published template shows, the one for the cart link first: `coupon` (the code
 * issued last), then every `coupons.<step key>`; a template that walks `coupons` shows them all.
 */
export function couponsShown(
  variables: readonly string[],
  context: Pick<StepContext, 'coupons' | 'last_coupon'>,
): CouponValue[] {
  const last = context.last_coupon;
  const keys = new Set<string>();
  for (const variable of variables) {
    const [root, key] = variable.split('.');
    if (root === 'coupon' && last) keys.add(last);
    if (root !== 'coupons') continue;
    if (key) keys.add(key);
    else for (const issued of Object.keys(context.coupons)) keys.add(issued);
  }
  const ordered = [...keys].sort((a, b) => Number(b === last) - Number(a === last));
  return ordered.flatMap((key) => context.coupons[key] ?? []);
}

/** BR-F19-170: the cart link carries the code the email shows (03 C-02). */
export function withVoucher(url: unknown, code: string): unknown {
  if (typeof url !== 'string' || !URL.canParse(url)) return url;
  const link = new URL(url);
  link.searchParams.set('voucher', code);
  return link.toString();
}

export function sendEmailStep(deps: {
  handlers: OperationHandlers;
  automation: AutomationDependencies;
  subjects: SubjectReader;
}): StepHandler {
  return async (input) => {
    const config = input.node.config as SendEmailConfig;
    const subject = await deps.subjects.read(
      input.organization_id,
      input.environment_id,
      input.context,
    );
    if (subject.gone) {
      return {
        port: 'not_sent',
        skip_reason: subject.gone,
        exit: { reason: 'exit_condition', detail: { subject: subject.gone } },
      };
    }
    const skip = (reason: string) => ({ port: 'not_sent', skip_reason: reason });
    const template = await findTemplate(config.template_id);
    const version = await publishedVersionOf(template);
    if (!version || template.archived_at !== null) return skip('template_unavailable');
    const marketing = input.journey.message_class === 'marketing';
    const topicId = config.topic_id
      ? (decodePublicId('stp', config.topic_id) ?? null)
      : input.journey.default_topic_id;
    const customer = await deps.automation.customers.byId(input.environment_id, input.customer_id);
    if (!customer?.email) return skip('no_address');
    if (marketing && !(await marketingConsentGiven(customer.id, 'email', topicId))) {
      return skip('no_consent');
    }

    const shown = couponsShown(version.variables_used, input.context);
    for (const coupon of shown) {
      const problem = await codeProblem(
        deps.handlers,
        input.organization_id,
        input.environment_id,
        coupon,
      );
      if (problem) return skip(problem);
    }
    const lastCoupon = input.context.last_coupon
      ? input.context.coupons[input.context.last_coupon]
      : undefined;
    const objects = { ...subject.objects };
    const cart = objects['checkout'] as Record<string, unknown> | undefined;
    if (cart && shown[0]) {
      objects['checkout'] = {
        ...cart,
        recovery_url: withVoucher(cart['recovery_url'], shown[0].code),
      };
    }

    await enqueueMessage(deps.automation, systemActor(), input.environment_id, {
      channel: 'email',
      messageClass: input.journey.message_class,
      customerId: customer.id,
      sourceType: 'journey',
      journeyId: input.journey.id,
      journeyVersionId: input.journey.version_id,
      enrollmentId: input.enrollment_id,
      nodeId: input.node.id,
      templateId: template.id,
      topicId,
      senderIdentityId: config.sender_identity_id
        ? (decodePublicId('sid', config.sender_identity_id) ?? null)
        : null,
      data: {
        ...objects,
        coupons: input.context.coupons,
        ...(lastCoupon ? { coupon: lastCoupon } : {}),
        journey: input.context.data,
        trigger: input.context.trigger,
        // What the send-time guard checks again, should the message be deferred.
        send_check: { coupons: shown },
      },
      idempotencyKey: input.key,
      isTest: input.is_test,
      options: {
        ...(config.track_opens === undefined ? {} : { track_opens: config.track_opens }),
        ...(config.track_clicks === undefined ? {} : { track_clicks: config.track_clicks }),
      },
    });
    return { port: 'next', messages_sent: 1 };
  };
}
