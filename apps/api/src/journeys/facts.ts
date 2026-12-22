// Collects what `validateJourney` needs to know about the things a definition references. F19's
// own tables are read here; the voucher comes through F13 `voucher.get` (03 C-27).
import { environmentOf } from '../attributes/support.js';
import {
  decodePublicId,
  validateJourney,
  voucherGet,
  type JourneyDefinition,
  type JourneyProblem,
  type JourneyValidation,
  type TemplateFacts,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { findTemplate, publishedVersionOf } from '../automations/templates.js';
import type { AudienceEntrySource } from './ports.js';

export type FactSources = { handlers: OperationHandlers; audiences: AudienceEntrySource };

export function withPermissions(context: OperationContext, ...add: string[]): OperationContext {
  return {
    ...context,
    principal: {
      ...context.principal,
      permissions: new Set([...context.principal.permissions, ...add]),
    },
  };
}

async function templateFacts(ref: string): Promise<TemplateFacts | null> {
  let template;
  try {
    template = await findTemplate(ref);
  } catch {
    return null;
  }
  if (template.archived_at !== null) return null;
  const version = await publishedVersionOf(template);
  return {
    channel: template.channel,
    kind: template.kind,
    published: version !== null,
    requiredObjects: version?.required_objects ?? [],
    couponKeys: [
      ...new Set(
        (version?.variables_used ?? [])
          .filter((variable) => variable.startsWith('coupons.'))
          .map((variable) => variable.split('.')[1] ?? '')
          .filter((key) => key !== ''),
      ),
    ],
    showsLastCoupon: (version?.variables_used ?? []).some(
      (variable) => variable === 'coupon' || variable.startsWith('coupon.'),
    ),
  };
}

export type ReEntrySettings = {
  re_entry_policy: string;
  re_entry_cooldown_seconds: number | null;
};

export async function validateDefinition(
  sources: FactSources,
  context: OperationContext,
  definition: JourneyDefinition & ReEntrySettings,
): Promise<JourneyValidation> {
  const environment = environmentOf(context);
  const templates = new Map<string, TemplateFacts>();
  const vouchers = new Map<string, { usable: boolean }>();
  const senderRefs = new Set<string>();
  for (const node of definition.graph.nodes) {
    const templateId = node.config['template_id'];
    if (node.type === 'send_email' && typeof templateId === 'string') {
      const facts = await templateFacts(templateId);
      if (facts) templates.set(templateId, facts);
      const sender = node.config['sender_identity_id'];
      if (typeof sender === 'string') senderRefs.add(sender);
    }
    const voucherId = node.config['voucher_id'];
    if (node.type === 'issue_coupon' && typeof voucherId === 'string') {
      try {
        const voucher = await invoke(
          sources.handlers,
          voucherGet,
          { id: voucherId },
          withPermissions(context, 'discounts:read'),
        );
        vouchers.set(voucherId, {
          usable: voucher.status === 'active' && voucher.personal_code_settings !== null,
        });
      } catch {
        // Not found: the validator reports it.
      }
    }
  }

  const verifiedSenders = new Set<string>();
  const senderIds = [...senderRefs].flatMap((ref) => decodePublicId('sid', ref) ?? []);
  if (senderIds.length > 0) {
    const rows = await db
      .select({ id: schema.senderIdentity.id, status: schema.senderIdentity.verification_status })
      .from(schema.senderIdentity)
      .where(inArray(schema.senderIdentity.id, senderIds));
    const verified = new Set(rows.filter((row) => row.status === 'verified').map((row) => row.id));
    for (const ref of senderRefs) {
      if (verified.has(decodePublicId('sid', ref) ?? '')) verifiedSenders.add(ref);
    }
  }
  const [email] = await db
    .select({ id: schema.messagingChannelConfig.id })
    .from(schema.messagingChannelConfig)
    .where(
      sql`${eq(schema.messagingChannelConfig.channel, 'email')} and ${schema.messagingChannelConfig.status} = 'active'`,
    )
    .limit(1);

  const audiences = new Set<string>();
  const trigger = definition.trigger_config;
  if (
    trigger.type === 'segment_entered' &&
    (await sources.audiences.exists(environment.id, trigger.segment_id))
  ) {
    audiences.add(trigger.segment_id);
  }

  const result = validateJourney(definition, {
    templates,
    vouchers,
    verifiedSenders,
    audiences,
    emailConfigured: email !== undefined,
    production: environment.kind === 'production',
  });
  if (
    definition.re_entry_policy === 'after_cooldown' &&
    definition.re_entry_cooldown_seconds === null
  ) {
    const problem: JourneyProblem = {
      code: 'JRN_INVALID_CONFIG',
      severity: 'error',
      node_id: null,
      details: { path: 're_entry_cooldown_seconds' },
    };
    result.errors.push(problem);
  }
  return result;
}
