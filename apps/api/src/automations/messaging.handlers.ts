import {
  ApiError,
  AUTOMATION_ERRORS,
  assertExpectedVersion,
  automationError,
  decodePublicId,
  resolveList,
  type messagingChannelConfigCreate,
  type messagingChannelConfigDelete,
  type messagingChannelConfigDisable,
  type messagingChannelConfigGet,
  type messagingChannelConfigList,
  type messagingChannelConfigTest,
  type messagingChannelConfigUpdate,
  type senderIdentityCreate,
  type senderIdentityDelete,
  type senderIdentityGet,
  type senderIdentityList,
  type senderIdentityUpdate,
  type senderIdentityVerify,
  type trackingDomainVerify,
} from '@commerce/contracts';
import { and, db, eq, inArray, ne, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { DatabaseChannelLookup } from '../integrations/ports.js';
import { inOrder, likeTerm, pageIds } from './list.js';
import {
  findConfig,
  findIdentity,
  presentConfig,
  presentIdentity,
  PROVIDER_BY_DEFINITION,
  verifyIdentity,
  verifyTrackingDomain,
} from './messaging.js';
import { expectedRecords, type ProviderRecord } from './messaging-verify.js';
import type { AutomationDependencies } from './ports.js';

// F19 §9.8 messaging configuration (slice F19.7): providers (`messaging_channel_config`), sender
// identities with their DNS verification (§7.6) and tracking domains (§8.12.4).

type ConfigRow = schema.MessagingChannelConfigRow;
type IdentityRow = schema.SenderIdentityRow;

/** §5.19 `rate_limit_per_second` when the request names none (the providers' documented defaults). */
const DEFAULT_RATE: Partial<Record<schema.MessagingProvider, string>> = {
  ses: '14',
  smtp: '5',
  twilio: '1',
};
const DEFAULT_SMS_SETTINGS = {
  allowed_countries: [],
  max_segments: 3,
  unicode_policy: 'allow',
  short_links: true,
  short_link_domain: null,
};

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

const stringSetting = (settings: Record<string, unknown>, key: string) => {
  const value = settings[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

export function messagingHandlers(deps: AutomationDependencies) {
  const channels = new DatabaseChannelLookup();
  const present = (row: ConfigRow) => presentConfig(row, deps.trackingHost);

  async function auditConfig(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    before: ConfigRow | null,
    after: ConfigRow | null,
  ) {
    const row = (after ?? before) as ConfigRow;
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'messaging_channel_config', id: row.id, display: row.name },
      before,
      after,
    });
  }

  async function auditIdentity(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    before: IdentityRow | null,
    after: IdentityRow | null,
  ) {
    const row = (after ?? before) as IdentityRow;
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: {
        type: 'sender_identity',
        id: row.id,
        display: row.from_email ?? row.sms_sender ?? row.viber_sender_name ?? row.id,
      },
      before,
      after,
    });
  }

  /** Clears the default flag of the other configs of (channel, purpose). */
  async function clearConfigDefault(row: Pick<ConfigRow, 'channel' | 'purpose'>, except?: string) {
    await db
      .update(schema.messagingChannelConfig)
      .set({ is_default: false })
      .where(
        and(
          eq(schema.messagingChannelConfig.channel, row.channel),
          eq(schema.messagingChannelConfig.purpose, row.purpose),
          eq(schema.messagingChannelConfig.is_default, true),
          ...(except ? [ne(schema.messagingChannelConfig.id, except)] : []),
        ),
      );
  }

  async function hasConfigDefault(channel: schema.MessagingChannel, purpose: string) {
    const [row] = await db
      .select({ id: schema.messagingChannelConfig.id })
      .from(schema.messagingChannelConfig)
      .where(
        and(
          eq(schema.messagingChannelConfig.channel, channel),
          sql`${schema.messagingChannelConfig.purpose} = ${purpose}`,
          eq(schema.messagingChannelConfig.is_default, true),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async function clearIdentityDefault(channel: schema.SenderChannel, except?: string) {
    await db
      .update(schema.senderIdentity)
      .set({ is_default: false })
      .where(
        and(
          eq(schema.senderIdentity.channel, channel),
          eq(schema.senderIdentity.is_default, true),
          ...(except ? [ne(schema.senderIdentity.id, except)] : []),
        ),
      );
  }

  function checkChannelFields(
    channel: schema.MessagingChannel,
    input: { tracking_domain?: string | null | undefined; sms_settings?: unknown },
  ) {
    if (input.tracking_domain && channel !== 'email') {
      throw invalid('tracking_domain', 'email_only');
    }
    if (input.sms_settings && channel !== 'sms') throw invalid('sms_settings', 'sms_only');
  }

  async function channelUuids(environmentId: string, refs: readonly string[] | undefined) {
    if (refs === undefined) return undefined;
    const ids = refs.map((ref, index) => {
      const id = decodePublicId('chn', ref);
      if (!id) throw notFound(`channel_ids.${String(index)}`);
      return id;
    });
    const existing = await channels.existing(environmentId, ids);
    const missing = ids.findIndex((id) => !existing.has(id));
    if (missing >= 0) throw notFound(`channel_ids.${String(missing)}`);
    return [...new Set(ids)];
  }

  /** The config a sender identity is bound to: the named one, else the default of the channel. */
  async function configForIdentity(
    channel: schema.SenderChannel,
    ref: string | null | undefined,
  ): Promise<ConfigRow | undefined> {
    if (ref) {
      const row = await findConfig(ref, { field: 'channel_config_id' });
      if (row.channel !== channel) throw invalid('channel_config_id', 'channel_mismatch');
      return row;
    }
    const [row] = await db
      .select()
      .from(schema.messagingChannelConfig)
      .where(
        and(
          eq(schema.messagingChannelConfig.channel, channel),
          eq(schema.messagingChannelConfig.is_default, true),
        ),
      )
      .orderBy(sql`case ${schema.messagingChannelConfig.purpose} when 'all' then 0 else 1 end`)
      .limit(1);
    return row;
  }

  /** §5.20: the records an email identity must publish, asking the provider when it manages domains. */
  async function recordsFor(domain: string, config: ConfigRow | undefined) {
    const settings = config?.settings ?? {};
    const options = {
      spfInclude: stringSetting(settings, 'spf_include'),
      dkimSelector: stringSetting(settings, 'dkim_selector'),
    };
    const connection = config?.integration_connection_id;
    if (!connection) return expectedRecords(domain, options);
    const described = await deps.providers.describe(connection);
    if (!described?.capabilities.includes('email.domains')) return expectedRecords(domain, options);
    const result = await deps.providers.invoke(connection, 'create_domain', { domain });
    if (!result.ok) {
      throw automationError('PROVIDER_ERROR', 'from_email', {
        provider_code: result.error.code,
        provider_message: result.error.message,
      });
    }
    const provider = (result.output as { dns_records: ProviderRecord[] }).dns_records;
    return expectedRecords(domain, { ...options, provider });
  }

  return {
    // -------------------------------------------------------------------------------------------
    // messaging_channel_config

    configList: (async (input, context) => {
      environmentOf(context);
      const list = resolveList(input, {
        sortable: ['name', 'created_at'],
        defaultSort: [{ field: 'created_at', direction: 'asc' }],
      });
      const where = sql.join(
        [
          input.channel ? sql`channel = ${input.channel}` : sql`true`,
          list.search ? sql`name ilike ${likeTerm(list.search)}` : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'messaging_channel_config.list',
        table: sql`messaging_channel_config`,
        list,
        columns: { id: sql`id`, name: sql`lower(name)`, created_at: sql`created_at` },
        where,
        filter: [input.channel ?? null],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.messagingChannelConfig)
            .where(inArray(schema.messagingChannelConfig.id, page.ids))
        : [];
      return { items: inOrder(page.ids, rows).map(present), page_info: page.page_info };
    }) satisfies OperationHandler<typeof messagingChannelConfigList>,

    configGet: (async (input, context) => {
      environmentOf(context);
      return present(await findConfig(input.id));
    }) satisfies OperationHandler<typeof messagingChannelConfigGet>,

    configCreate: (async (input, context) => {
      environmentOf(context);
      const connectionId = decodePublicId('con', input.integration_connection_id);
      if (!connectionId) throw notFound('integration_connection_id');
      const connection = await deps.providers.describe(connectionId);
      if (!connection) throw notFound('integration_connection_id');
      const binding = PROVIDER_BY_DEFINITION[connection.definitionKey];
      if (!binding || binding.channel !== input.channel) {
        throw invalid('integration_connection_id', 'channel_mismatch', {
          definition: connection.definitionKey,
        });
      }
      checkChannelFields(input.channel, input);
      const purpose = input.purpose ?? 'all';
      const makeDefault =
        input.is_default === true || !(await hasConfigDefault(input.channel, purpose));
      if (makeDefault) await clearConfigDefault({ channel: input.channel, purpose });
      const [row] = await db
        .insert(schema.messagingChannelConfig)
        .values({
          channel: input.channel,
          provider: binding.provider,
          integration_connection_id: connectionId,
          name: input.name,
          purpose,
          is_default: makeDefault,
          rate_limit_per_second:
            input.rate_limit_per_second === undefined
              ? (DEFAULT_RATE[binding.provider] ?? '10')
              : String(input.rate_limit_per_second),
          daily_quota: input.daily_quota ?? null,
          settings: input.settings ?? {},
          tracking_domain: input.tracking_domain ?? null,
          tracking_domain_status: input.tracking_domain ? 'pending' : null,
          sms_settings:
            input.channel === 'sms' ? (input.sms_settings ?? DEFAULT_SMS_SETTINGS) : null,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditConfig(context, 'messaging_channel_config.create', 'create', null, row);
      return present(row);
    }) satisfies OperationHandler<typeof messagingChannelConfigCreate>,

    configUpdate: (async (input, context) => {
      environmentOf(context);
      const before = await findConfig(input.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      checkChannelFields(before.channel, input);
      const purpose = input.purpose ?? before.purpose;
      const isDefault = input.is_default ?? before.is_default;
      if (isDefault) await clearConfigDefault({ channel: before.channel, purpose }, before.id);
      const domainChanged =
        input.tracking_domain !== undefined && input.tracking_domain !== before.tracking_domain;
      const [row] = await db
        .update(schema.messagingChannelConfig)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          purpose,
          is_default: isDefault,
          ...(input.rate_limit_per_second === undefined
            ? {}
            : { rate_limit_per_second: String(input.rate_limit_per_second) }),
          ...(input.daily_quota === undefined ? {} : { daily_quota: input.daily_quota }),
          ...(input.settings === undefined ? {} : { settings: input.settings }),
          ...(input.sms_settings === undefined ? {} : { sms_settings: input.sms_settings }),
          ...(domainChanged
            ? {
                tracking_domain: input.tracking_domain ?? null,
                tracking_domain_status: input.tracking_domain ? ('pending' as const) : null,
                tracking_domain_checked_at: null,
              }
            : {}),
          version: sql`${schema.messagingChannelConfig.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.messagingChannelConfig.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditConfig(context, 'messaging_channel_config.update', 'update', before, row);
      return present(row);
    }) satisfies OperationHandler<typeof messagingChannelConfigUpdate>,

    configDisable: (async (input, context) => {
      environmentOf(context);
      const before = await findConfig(input.id, { lock: true });
      const status = input.enabled === true ? 'active' : 'disabled';
      if (before.status === status) return present(before);
      const [row] = await db
        .update(schema.messagingChannelConfig)
        .set({
          status,
          version: sql`${schema.messagingChannelConfig.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.messagingChannelConfig.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditConfig(context, 'messaging_channel_config.disable', 'update', before, row);
      return present(row);
    }) satisfies OperationHandler<typeof messagingChannelConfigDisable>,

    configDelete: (async (input, context) => {
      environmentOf(context);
      const before = await findConfig(input.id, { lock: true });
      await db
        .delete(schema.messagingChannelConfig)
        .where(eq(schema.messagingChannelConfig.id, before.id));
      await auditConfig(context, 'messaging_channel_config.delete', 'delete', before, null);
      return { id: input.id, deleted: true as const };
    }) satisfies OperationHandler<typeof messagingChannelConfigDelete>,

    configTest: (async (input, context) => {
      environmentOf(context);
      const before = await findConfig(input.id, { lock: true });
      const connection = before.integration_connection_id;
      const result = connection
        ? await deps.providers.invoke(connection, 'health_check', {})
        : ({
            ok: false,
            error: {
              code: 'CHANNEL_NOT_CONFIGURED',
              message: AUTOMATION_ERRORS.CHANNEL_NOT_CONFIGURED.message.source,
              retryable: false,
            },
          } as const);
      const healthy = result.ok && (result.output as { ok?: boolean } | undefined)?.ok !== false;
      const now = deps.now().toISOString();
      const previous = before.health;
      const error = result.ok
        ? healthy
          ? null
          : { code: 'PROVIDER_ERROR', message: AUTOMATION_ERRORS.PROVIDER_ERROR.message.source }
        : { code: result.error.code, message: result.error.message };
      const health = error
        ? { ...previous, last_error_at: now, last_error: error.message }
        : { ...previous, last_success_at: now };
      const status =
        before.status === 'disabled'
          ? before.status
          : error
            ? ('error' as const)
            : ('active' as const);
      const [row] = await db
        .update(schema.messagingChannelConfig)
        .set({ health, status })
        .where(eq(schema.messagingChannelConfig.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditConfig(context, 'messaging_channel_config.test', 'execute', before, row);
      return { ok: error === null, error, config: present(row) };
    }) satisfies OperationHandler<typeof messagingChannelConfigTest>,

    trackingDomainVerify: (async (input, context) => {
      environmentOf(context);
      const before = await findConfig(input.channel_config_id, {
        lock: true,
        field: 'channel_config_id',
      });
      const row = await verifyTrackingDomain(deps, before);
      return {
        tracking_domain: row.tracking_domain,
        status: row.tracking_domain_status,
        target: row.tracking_domain ? deps.trackingHost : null,
      };
    }) satisfies OperationHandler<typeof trackingDomainVerify>,

    // -------------------------------------------------------------------------------------------
    // sender_identity

    identityList: (async (input, context) => {
      environmentOf(context);
      const list = resolveList(input, {
        sortable: ['from_email', 'created_at'],
        defaultSort: [{ field: 'created_at', direction: 'asc' }],
      });
      const where = sql.join(
        [
          input.channel ? sql`channel = ${input.channel}` : sql`true`,
          input.verification_status
            ? sql`verification_status = ${input.verification_status}`
            : sql`true`,
          list.search
            ? sql`(from_email ilike ${likeTerm(list.search)} or from_name ilike ${likeTerm(list.search)} or sms_sender ilike ${likeTerm(list.search)})`
            : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'sender_identity.list',
        table: sql`sender_identity`,
        list,
        columns: {
          id: sql`id`,
          from_email: sql`coalesce(lower(from_email), '')`,
          created_at: sql`created_at`,
        },
        where,
        filter: [input.channel ?? null, input.verification_status ?? null],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.senderIdentity)
            .where(inArray(schema.senderIdentity.id, page.ids))
        : [];
      return { items: inOrder(page.ids, rows).map(presentIdentity), page_info: page.page_info };
    }) satisfies OperationHandler<typeof senderIdentityList>,

    identityGet: (async (input, context) => {
      environmentOf(context);
      return presentIdentity(await findIdentity(input.id));
    }) satisfies OperationHandler<typeof senderIdentityGet>,

    identityCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = input.channel;
      if (channel === 'email' && !input.from_email) {
        throw new ApiError({ code: 'REQUIRED', field: 'from_email' });
      }
      if ((channel === 'sms' || channel === 'whatsapp') && !input.sms_sender) {
        throw new ApiError({ code: 'REQUIRED', field: 'sms_sender' });
      }
      if (channel === 'viber' && !input.viber_sender_name) {
        throw new ApiError({ code: 'REQUIRED', field: 'viber_sender_name' });
      }
      if (channel !== 'email' && input.from_email) throw invalid('from_email', 'email_only');
      const config = await configForIdentity(channel, input.channel_config_id);
      const fromEmail = input.from_email?.trim() ?? null;
      const domain = fromEmail ? (fromEmail.split('@')[1] ?? '').toLowerCase() : null;
      if (fromEmail) {
        const [taken] = await db
          .select({ id: schema.senderIdentity.id })
          .from(schema.senderIdentity)
          .where(
            and(
              eq(schema.senderIdentity.channel, channel),
              sql`lower(${schema.senderIdentity.from_email}) = ${fromEmail.toLowerCase()}`,
            ),
          )
          .limit(1);
        if (taken) throw new ApiError({ code: 'UNIQUE', field: 'from_email' });
      }
      const channelIds = await channelUuids(environment.id, input.channel_ids);
      const records = domain ? await recordsFor(domain, config) : [];
      const [existingDefault] = await db
        .select({ id: schema.senderIdentity.id })
        .from(schema.senderIdentity)
        .where(
          and(
            eq(schema.senderIdentity.channel, channel),
            eq(schema.senderIdentity.is_default, true),
          ),
        )
        .limit(1);
      const makeDefault = input.is_default === true || existingDefault === undefined;
      if (makeDefault) await clearIdentityDefault(channel);
      const [row] = await db
        .insert(schema.senderIdentity)
        .values({
          channel,
          channel_config_id: input.channel_config_id ? (config?.id ?? null) : null,
          from_email: fromEmail,
          from_name: input.from_name ?? null,
          reply_to_email: input.reply_to_email ?? null,
          domain,
          dns_records: records,
          // §7.6: email waits for DNS and Viber for the provider; an SMS/WhatsApp sender is
          // registered with the provider account and usable at once.
          verification_status: channel === 'sms' || channel === 'whatsapp' ? 'verified' : 'pending',
          status_changed_at: deps.now(),
          sms_sender: input.sms_sender ?? null,
          sms_sender_type: input.sms_sender_type ?? null,
          viber_sender_name: input.viber_sender_name ?? null,
          viber_service_id: input.viber_service_id ?? null,
          countries: input.countries ?? [],
          is_default: makeDefault,
          channel_ids: channelIds ?? [],
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditIdentity(context, 'sender_identity.create', 'create', null, row);
      return presentIdentity(row);
    }) satisfies OperationHandler<typeof senderIdentityCreate>,

    identityUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findIdentity(input.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      const config =
        input.channel_config_id === undefined
          ? undefined
          : input.channel_config_id === null
            ? null
            : await configForIdentity(before.channel, input.channel_config_id);
      const channelIds = await channelUuids(environment.id, input.channel_ids);
      if (input.is_default === true) await clearIdentityDefault(before.channel, before.id);
      const [row] = await db
        .update(schema.senderIdentity)
        .set({
          ...(config === undefined ? {} : { channel_config_id: config?.id ?? null }),
          ...(input.from_name === undefined ? {} : { from_name: input.from_name }),
          ...(input.reply_to_email === undefined ? {} : { reply_to_email: input.reply_to_email }),
          ...(input.sms_sender === undefined ? {} : { sms_sender: input.sms_sender }),
          ...(input.sms_sender_type === undefined
            ? {}
            : { sms_sender_type: input.sms_sender_type }),
          ...(input.viber_sender_name === undefined
            ? {}
            : { viber_sender_name: input.viber_sender_name }),
          ...(input.viber_service_id === undefined
            ? {}
            : { viber_service_id: input.viber_service_id }),
          ...(input.countries === undefined ? {} : { countries: input.countries }),
          ...(input.is_default === undefined ? {} : { is_default: input.is_default }),
          ...(channelIds === undefined ? {} : { channel_ids: channelIds }),
          version: sql`${schema.senderIdentity.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.senderIdentity.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditIdentity(context, 'sender_identity.update', 'update', before, row);
      return presentIdentity(row);
    }) satisfies OperationHandler<typeof senderIdentityUpdate>,

    identityDelete: (async (input, context) => {
      environmentOf(context);
      const before = await findIdentity(input.id, { lock: true });
      await db.delete(schema.senderIdentity).where(eq(schema.senderIdentity.id, before.id));
      await auditIdentity(context, 'sender_identity.delete', 'delete', before, null);
      return { id: input.id, deleted: true as const };
    }) satisfies OperationHandler<typeof senderIdentityDelete>,

    identityVerify: (async (input, context) => {
      environmentOf(context);
      const before = await findIdentity(input.id, { lock: true });
      const row = await verifyIdentity(deps, context, before, { requested: true });
      if (row !== before) {
        await auditIdentity(context, 'sender_identity.verify', 'execute', before, row);
      }
      return presentIdentity(row);
    }) satisfies OperationHandler<typeof senderIdentityVerify>,
  };
}
