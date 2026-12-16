import {
  ApiError,
  automationError,
  decodePublicId,
  encodePublicId,
  newRequestId,
  type ChannelConfig,
  type SenderIdentity,
} from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, notFound, type EventContext } from '../attributes/support.js';
import type { AutomationDependencies } from './ports.js';
import {
  checkRecords,
  nextStatus,
  RECHECK_INTERVAL_MS,
  trackingDomainStatus,
} from './messaging-verify.js';

// F19 §5.19–5.20, §7.6, §8.12.5: rows, presentation, verification runs and sender resolution of
// the messaging configuration (slice F19.7).

type ConfigRow = schema.MessagingChannelConfigRow;
type IdentityRow = schema.SenderIdentityRow;

type MessagingDependencies = Pick<
  AutomationDependencies,
  'dns' | 'providers' | 'senderAlerts' | 'now' | 'trackingHost'
>;

/**
 * F24 definition key → §5.19 provider and the channel it serves. Connectors not listed (for
 * example `smsapi_pl`) cannot back a channel config yet.
 */
export const PROVIDER_BY_DEFINITION: Readonly<
  Record<string, { provider: schema.MessagingProvider; channel: schema.MessagingChannel }>
> = {
  amazon_ses: { provider: 'ses', channel: 'email' },
  smtp: { provider: 'smtp', channel: 'email' },
  postmark: { provider: 'postmark', channel: 'email' },
  sendgrid: { provider: 'sendgrid', channel: 'email' },
  mailgun: { provider: 'mailgun', channel: 'email' },
  twilio_sms: { provider: 'twilio', channel: 'sms' },
  vonage_sms: { provider: 'vonage', channel: 'sms' },
  fcm: { provider: 'fcm', channel: 'push' },
  apns: { provider: 'apns', channel: 'push' },
  onesignal: { provider: 'onesignal', channel: 'push' },
  meta_whatsapp: { provider: 'whatsapp_cloud', channel: 'whatsapp' },
  twilio_whatsapp: { provider: 'twilio_whatsapp', channel: 'whatsapp' },
  infobip_viber: { provider: 'infobip_viber', channel: 'viber' },
  vonage_viber: { provider: 'vonage_viber', channel: 'viber' },
  slack: { provider: 'slack', channel: 'slack' },
};

export const configId = (id: string) => encodePublicId('mcc', id);
export const identityId = (id: string) => encodePublicId('sid', id);

export function presentConfig(row: ConfigRow, trackingHost: string): ChannelConfig {
  return {
    id: configId(row.id),
    channel: row.channel,
    provider: row.provider,
    integration_connection_id: row.integration_connection_id
      ? encodePublicId('con', row.integration_connection_id)
      : null,
    name: row.name,
    purpose: row.purpose,
    is_default: row.is_default,
    status: row.status,
    health: row.health,
    rate_limit_per_second: row.rate_limit_per_second,
    daily_quota: row.daily_quota,
    settings: row.settings,
    tracking_domain: row.tracking_domain,
    tracking_domain_status: row.tracking_domain_status,
    tracking_domain_target: row.tracking_domain ? trackingHost : null,
    sms_settings: (row.sms_settings as ChannelConfig['sms_settings'] | null) ?? null,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function presentIdentity(row: IdentityRow): SenderIdentity {
  return {
    id: identityId(row.id),
    channel: row.channel,
    channel_config_id: row.channel_config_id ? configId(row.channel_config_id) : null,
    from_email: row.from_email,
    from_name: row.from_name,
    reply_to_email: row.reply_to_email,
    domain: row.domain,
    dns_records: row.dns_records,
    verification_status: row.verification_status,
    dmarc_policy: row.dmarc_policy,
    last_checked_at: row.last_checked_at ? row.last_checked_at.toISOString() : null,
    sms_sender: row.sms_sender,
    sms_sender_type: row.sms_sender_type,
    viber_sender_name: row.viber_sender_name,
    viber_service_id: row.viber_service_id,
    countries: row.countries,
    is_default: row.is_default,
    channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function findConfig(ref: string, options: { lock?: boolean; field?: string } = {}) {
  const id = decodePublicId('mcc', ref);
  if (id === undefined) throw notFound(options.field ?? 'id');
  const query = db
    .select()
    .from(schema.messagingChannelConfig)
    .where(eq(schema.messagingChannelConfig.id, id))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field ?? 'id');
  return row;
}

export async function findIdentity(ref: string, options: { lock?: boolean } = {}) {
  const id = decodePublicId('sid', ref);
  if (id === undefined) throw notFound('id');
  const query = db
    .select()
    .from(schema.senderIdentity)
    .where(eq(schema.senderIdentity.id, id))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

/** Runs the DNS check of one identity and applies §7.6; emits and alerts on a change. */
export async function verifyIdentity(
  deps: MessagingDependencies,
  context: EventContext,
  row: IdentityRow,
  options: { requested?: boolean } = {},
): Promise<IdentityRow> {
  const now = deps.now();
  if (row.channel !== 'email') return row;
  const check = await checkRecords(deps.dns, row.dns_records, now);
  if (check.inconclusive) return row;
  const status = nextStatus(
    row.verification_status,
    row.status_changed_at,
    check.ok,
    now,
    options.requested ?? false,
  );
  const changed = status !== row.verification_status;
  const [updated] = await db
    .update(schema.senderIdentity)
    .set({
      dns_records: check.records,
      dmarc_policy: check.dmarcPolicy,
      last_checked_at: now,
      verification_status: status,
      ...(changed ? { status_changed_at: now } : {}),
      version: sql`${schema.senderIdentity.version} + 1`,
    })
    .where(eq(schema.senderIdentity.id, row.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'INTERNAL' });
  if (changed) {
    await emit(context, 'sender_identity.verification_changed', row.id, {
      sender_identity_id: identityId(row.id),
      domain: row.domain,
      old_status: row.verification_status,
      new_status: status,
      failing_records: check.failing,
    });
    // AC-F19-52: a verified identity that loses a record (and one that then fails) alerts staff.
    if (status === 'degraded' || (status === 'failed' && row.verification_status === 'degraded')) {
      await deps.senderAlerts.send({
        environmentId: row.environment_id,
        type: 'staff.integration_error',
        senderIdentityId: identityId(row.id),
        status,
        failingRecords: check.failing,
      });
    }
  }
  return updated;
}

/** Re-checks a tracking domain CNAME (§8.12.4); a verified one that lost it becomes `failed`. */
export async function verifyTrackingDomain(
  deps: MessagingDependencies,
  row: ConfigRow,
): Promise<ConfigRow> {
  if (!row.tracking_domain) return row;
  const found = await trackingDomainStatus(deps.dns, row.tracking_domain, deps.trackingHost);
  if (found === null) return row;
  const status: schema.TrackingDomainStatus =
    found === 'verified'
      ? 'verified'
      : row.tracking_domain_status === 'verified'
        ? 'failed'
        : 'pending';
  const [updated] = await db
    .update(schema.messagingChannelConfig)
    .set({ tracking_domain_status: status, tracking_domain_checked_at: deps.now() })
    .where(eq(schema.messagingChannelConfig.id, row.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'INTERNAL' });
  return updated;
}

export const VERIFICATION_JOB = 'automations.sender_verification';

/**
 * The `automations.sender_verification` job (§7.6, AC-F19-52): pending identities on every run,
 * verified and degraded ones every 24 h; pending tracking domains and verified ones every 24 h.
 */
export async function verificationTick(deps: MessagingDependencies): Promise<number> {
  const now = deps.now();
  const recheckBefore = new Date(now.getTime() - RECHECK_INTERVAL_MS);
  const due = await runCrossEnv('sender_identity_verification', async () => {
    const found = await db.execute<{
      kind: 'identity' | 'tracking';
      id: string;
      environment_id: string;
      organization_id: string;
    }>(sql`
      (select 'identity' as kind, s.id, s.environment_id, e.organization_id
         from sender_identity s join environment e on e.id = s.environment_id
        where s.channel = 'email'
          and (s.verification_status = 'pending'
               or (s.verification_status in ('verified', 'degraded')
                   and (s.last_checked_at is null or s.last_checked_at < ${recheckBefore})))
        order by s.last_checked_at nulls first
        limit 500)
      union all
      (select 'tracking' as kind, c.id, c.environment_id, e.organization_id
         from messaging_channel_config c join environment e on e.id = c.environment_id
        where c.tracking_domain is not null
          and (c.tracking_domain_status = 'pending'
               or (c.tracking_domain_status = 'verified'
                   and (c.tracking_domain_checked_at is null
                        or c.tracking_domain_checked_at < ${recheckBefore})))
        limit 500)`);
    return found.rows;
  });
  const context: EventContext = {
    requestId: newRequestId(),
    principal: { actor: { type: 'system', id: null } },
  };
  let checked = 0;
  for (const item of due) {
    await runInScope(
      {
        kind: 'environment',
        organizationId: item.organization_id,
        environmentId: item.environment_id,
      },
      async () => {
        if (item.kind === 'tracking') {
          const [row] = await db
            .select()
            .from(schema.messagingChannelConfig)
            .where(eq(schema.messagingChannelConfig.id, item.id))
            .for('update', { skipLocked: true });
          if (row) await verifyTrackingDomain(deps, row);
        } else {
          const [row] = await db
            .select()
            .from(schema.senderIdentity)
            .where(eq(schema.senderIdentity.id, item.id))
            .for('update', { skipLocked: true });
          if (row) await verifyIdentity(deps, context, row);
        }
        checked += 1;
      },
    );
  }
  return checked;
}

export type ResolvedSender =
  | { ok: true; identity: IdentityRow; fallback: boolean }
  | { ok: false; reason: 'sender_unverified' | 'channel_not_configured' };

/**
 * F19 §7.6 / AC-F19-52: the identity a message is sent from. Marketing needs a verified identity:
 * an unverified or degraded one falls back to the default verified identity of the channel, else
 * the message is dropped `sender_unverified`. Transactional messages may still use a degraded one.
 */
export async function resolveSender(
  channel: schema.SenderChannel,
  messageClass: 'marketing' | 'transactional',
  senderIdentityId?: string | null,
): Promise<ResolvedSender> {
  const byId = senderIdentityId
    ? (
        await db
          .select()
          .from(schema.senderIdentity)
          .where(
            and(
              eq(schema.senderIdentity.id, senderIdentityId),
              eq(schema.senderIdentity.channel, channel),
            ),
          )
          .limit(1)
      )[0]
    : undefined;
  const [fallback] = await db
    .select()
    .from(schema.senderIdentity)
    .where(
      and(eq(schema.senderIdentity.channel, channel), eq(schema.senderIdentity.is_default, true)),
    )
    .limit(1);
  const chosen = byId ?? fallback;
  if (!chosen) return { ok: false, reason: 'channel_not_configured' };
  const usable = (row: IdentityRow) =>
    row.verification_status === 'verified' ||
    (messageClass === 'transactional' && row.verification_status === 'degraded');
  if (usable(chosen)) return { ok: true, identity: chosen, fallback: false };
  if (fallback && fallback.id !== chosen.id && fallback.verification_status === 'verified') {
    return { ok: true, identity: fallback, fallback: true };
  }
  return { ok: false, reason: 'sender_unverified' };
}

export function requireActiveProvider(row: ConfigRow | undefined): ConfigRow {
  if (!row || row.status !== 'active') throw automationError('CHANNEL_NOT_CONFIGURED');
  return row;
}
