import { createHash } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  automationError,
  decodePublicId,
  resolveList,
  type consentConfirm,
  type consentHistory,
  type consentList,
  type consentSubscribe,
  type consentUnsubscribe,
  type consentUpdate,
  type preferencesGet,
  type preferencesUpdate,
  type subscriptionTopicArchive,
  type subscriptionTopicCreate,
  type subscriptionTopicGet,
  type subscriptionTopicList,
  type subscriptionTopicReorder,
  type subscriptionTopicUpdate,
  type suppressionAdd,
  type suppressionList,
  type suppressionRemove,
} from '@commerce/contracts';
import { asc, db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import {
  captureConsent,
  confirmConsent,
  customerAddress,
  ensureTopics,
  findTopic,
  hashOf,
  normalizeAddress,
  preferencesOf,
  presentConsent,
  presentSuppression,
  presentTopics,
  setConsent,
  topicId,
  topicsById,
  unsubscribe,
  updatePreferences,
  addSuppression,
  removeSuppression,
  type ConsentActor,
} from './consent.js';
import { verifyConsentToken } from './consent-tokens.js';
import { inOrder, likeTerm, pageIds } from './list.js';
import type { AutomationDependencies, CustomerSummary } from './ports.js';

// F19 §9.8 (topics, suppressions, admin consent) and §9.10 (storefront consent, preferences,
// unsubscribe) of slice F19.8.

type TopicRow = schema.SubscriptionTopicRow;

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

function actorOf(context: OperationContext): ConsentActor {
  return {
    requestId: context.requestId,
    principal: context.principal,
    ...(context.via ? { via: context.via } : {}),
    ip: context.request.ip,
    userAgent: context.request.userAgent,
  };
}

const sourceHash = (name: string | null | undefined, description: string | null | undefined) =>
  createHash('sha256')
    .update(`${name ?? ''}\u0000${description ?? ''}`)
    .digest('hex');

export function consentHandlers(deps: AutomationDependencies) {
  async function auditTopic(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update',
    before: TopicRow | null,
    after: TopicRow,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'subscription_topic', id: after.id, display: after.key },
      before,
      after,
    });
  }

  async function writeTranslations(
    environmentId: string,
    topic: TopicRow,
    translations:
      | readonly {
          locale: string;
          name?: string | null | undefined;
          description?: string | null | undefined;
        }[]
      | undefined,
  ) {
    if (translations === undefined) return;
    await db
      .delete(schema.subscriptionTopicTranslation)
      .where(eq(schema.subscriptionTopicTranslation.subscription_topic_id, topic.id));
    const rows = translations.filter((t) => t.name || t.description);
    if (new Set(rows.map((t) => t.locale)).size !== rows.length)
      throw invalid('translations', 'duplicate_locale');
    if (rows.length === 0) return;
    await db.insert(schema.subscriptionTopicTranslation).values(
      rows.map((t) => ({
        environment_id: environmentId,
        subscription_topic_id: topic.id,
        locale: t.locale,
        name: t.name ?? null,
        description: t.description ?? null,
        source_hash: sourceHash(topic.name, topic.description),
      })),
    );
  }

  const presentOne = async (row: TopicRow) => (await presentTopics([row]))[0] as never;

  async function customerOf(context: OperationContext, ref: string): Promise<CustomerSummary> {
    const environment = environmentOf(context);
    const customer = await deps.customers.find(environment.id, ref).catch(() => {
      throw notFound('customer_id');
    });
    return customer;
  }

  /** The shopper of a storefront call: the pref token's customer, else the customer token's. */
  async function shopperOf(
    context: OperationContext,
    prefToken: string | undefined,
  ): Promise<CustomerSummary> {
    const environment = environmentOf(context);
    let customerId: string | undefined;
    if (prefToken !== undefined) {
      const payload = verifyConsentToken(deps.messagingTokenKey, prefToken, 'p', deps.now());
      if (!payload || payload.e !== environment.id)
        throw automationError('PREFERENCE_TOKEN_INVALID', 'pref_token');
      customerId = payload.c;
    } else {
      customerId = context.customer?.customerId;
    }
    if (!customerId) throw automationError('PREFERENCE_TOKEN_INVALID', 'pref_token');
    const customer = await deps.customers.byId(environment.id, customerId);
    if (!customer) throw automationError('PREFERENCE_TOKEN_INVALID', 'pref_token');
    return customer;
  }

  return {
    // -----------------------------------------------------------------------------------------
    // topics

    topicList: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureTopics(environment.id);
      const list = resolveList(input, {
        sortable: ['sort', 'key', 'created_at'],
        defaultSort: [{ field: 'sort', direction: 'asc' }],
      });
      const status = input.status ?? 'active';
      const where = sql.join(
        [
          status === 'all' ? sql`true` : sql`status = ${status}`,
          list.search
            ? sql`(key ilike ${likeTerm(list.search)} or name ilike ${likeTerm(list.search)})`
            : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'subscription_topic.list',
        table: sql`subscription_topic`,
        list,
        columns: { id: sql`id`, sort: sql`sort`, key: sql`key`, created_at: sql`created_at` },
        where,
        filter: [status],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.subscriptionTopic)
            .where(inArray(schema.subscriptionTopic.id, page.ids))
        : [];
      return { items: await presentTopics(inOrder(page.ids, rows)), page_info: page.page_info };
    }) satisfies OperationHandler<typeof subscriptionTopicList>,

    topicGet: (async (input, context) => {
      const environment = environmentOf(context);
      return presentOne(await findTopic(environment.id, input.id));
    }) satisfies OperationHandler<typeof subscriptionTopicGet>,

    topicCreate: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureTopics(environment.id);
      const [last] = await db
        .select({ sort: sql<number>`coalesce(max(${schema.subscriptionTopic.sort}), -1)` })
        .from(schema.subscriptionTopic);
      const inserted = await db
        .insert(schema.subscriptionTopic)
        .values({
          environment_id: environment.id,
          key: input.key,
          name: input.name,
          description: input.description ?? null,
          channels: input.channels ? [...new Set(input.channels)] : ['email'],
          default_status: input.default_status ?? 'opted_out',
          is_public: input.is_public ?? true,
          requires_double_opt_in: input.requires_double_opt_in ?? false,
          sort: (last?.sort ?? -1) + 1,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .onConflictDoNothing()
        .returning();
      const row = inserted[0];
      if (!row) throw new ApiError({ code: 'UNIQUE', field: 'key' });
      await writeTranslations(environment.id, row, input.translations);
      await auditTopic(context, 'subscription_topic.create', 'create', null, row);
      return presentOne(row);
    }) satisfies OperationHandler<typeof subscriptionTopicCreate>,

    topicUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findTopic(environment.id, input.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      const [row] = await db
        .update(schema.subscriptionTopic)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.channels === undefined ? {} : { channels: [...new Set(input.channels)] }),
          ...(input.default_status === undefined ? {} : { default_status: input.default_status }),
          ...(input.is_public === undefined ? {} : { is_public: input.is_public }),
          ...(input.requires_double_opt_in === undefined
            ? {}
            : { requires_double_opt_in: input.requires_double_opt_in }),
          version: sql`${schema.subscriptionTopic.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.subscriptionTopic.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeTranslations(environment.id, row, input.translations);
      await auditTopic(context, 'subscription_topic.update', 'update', before, row);
      return presentOne(row);
    }) satisfies OperationHandler<typeof subscriptionTopicUpdate>,

    topicArchive: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findTopic(environment.id, input.id, { lock: true });
      const status = input.archived === false ? 'active' : 'archived';
      if (before.status === status) return presentOne(before);
      const [row] = await db
        .update(schema.subscriptionTopic)
        .set({
          status,
          version: sql`${schema.subscriptionTopic.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.subscriptionTopic.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await auditTopic(context, 'subscription_topic.archive', 'update', before, row);
      return presentOne(row);
    }) satisfies OperationHandler<typeof subscriptionTopicArchive>,

    topicReorder: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureTopics(environment.id);
      const ids = input.ids.map((ref, index) => {
        const id = decodePublicId('stp', ref);
        if (!id) throw notFound(`ids.${String(index)}`);
        return id;
      });
      if (new Set(ids).size !== ids.length) throw invalid('ids', 'duplicate');
      const all = await db
        .select()
        .from(schema.subscriptionTopic)
        .orderBy(asc(schema.subscriptionTopic.sort), asc(schema.subscriptionTopic.key))
        .for('update');
      const missing = ids.findIndex((id) => !all.some((row) => row.id === id));
      if (missing >= 0) throw notFound(`ids.${String(missing)}`);
      const ordered = [
        ...ids.map((id) => all.find((row) => row.id === id) as TopicRow),
        ...all.filter((row) => !ids.includes(row.id)),
      ];
      const changed: TopicRow[] = [];
      for (const [sort, row] of ordered.entries()) {
        if (row.sort === sort) {
          changed.push(row);
          continue;
        }
        const [updated] = await db
          .update(schema.subscriptionTopic)
          .set({
            sort,
            version: sql`${schema.subscriptionTopic.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.subscriptionTopic.id, row.id))
          .returning();
        changed.push(updated ?? row);
      }
      await writeAudit(deps.audit, context, {
        operation: 'subscription_topic.reorder',
        action: 'update',
        resource: { type: 'subscription_topic', id: environment.id, display: 'order' },
        context: { order: ordered.map((row) => row.key) },
      });
      return { items: await presentTopics(changed) };
    }) satisfies OperationHandler<typeof subscriptionTopicReorder>,

    // -----------------------------------------------------------------------------------------
    // consent (admin)

    consentList: (async (input, context) => {
      const customer = await customerOf(context, input.customer_id);
      const list = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'asc' }],
      });
      const page = await pageIds(context, {
        op: 'consent.list',
        table: sql`messaging_consent`,
        list,
        columns: { id: sql`id`, created_at: sql`created_at` },
        where: sql`customer_id = ${customer.id}`,
        filter: [customer.id],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.messagingConsent)
            .where(inArray(schema.messagingConsent.id, page.ids))
        : [];
      const ordered = inOrder(page.ids, rows);
      const topics = await topicsById(ordered.map((row) => row.topic_id));
      return {
        items: ordered.map((row) => presentConsent(row, topics)),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof consentList>,

    consentHistory: (async (input, context) => {
      const customer = await customerOf(context, input.customer_id);
      const list = resolveList(input, {
        sortable: ['occurred_at'],
        defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
      });
      const page = await pageIds(context, {
        op: 'consent.history',
        table: sql`messaging_consent_event`,
        list,
        columns: { id: sql`id`, occurred_at: sql`occurred_at` },
        where: sql`customer_id = ${customer.id}`,
        filter: [customer.id],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.messagingConsentEvent)
            .where(inArray(schema.messagingConsentEvent.id, page.ids))
        : [];
      return {
        items: inOrder(page.ids, rows).map((row) => ({
          channel: row.channel,
          topic_id: row.topic_id ? topicId(row.topic_id) : null,
          old_status: row.old_status,
          new_status: row.new_status,
          source: row.source,
          source_detail: row.source_detail,
          consent_text: row.consent_text,
          ip_address: row.ip_address,
          user_agent: row.user_agent,
          actor: { type: row.actor_type, id: row.actor_id },
          occurred_at: row.occurred_at.toISOString(),
        })),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof consentHistory>,

    consentUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await customerOf(context, input.customer_id);
      const address = customerAddress(customer, input.channel);
      if (address === null && input.channel !== 'push' && input.status === 'subscribed') {
        throw automationError(
          'CONSENT_ADDRESS_MISSING',
          input.channel === 'email' ? 'email' : 'phone',
        );
      }
      const topic = input.topic_id
        ? await findTopic(environment.id, input.topic_id, { field: 'topic_id' })
        : null;
      if (topic && !topic.channels.includes(input.channel))
        throw invalid('topic_id', 'channel_not_allowed');
      const { row, old, changed } = await setConsent(
        deps,
        environment.id,
        actorOf(context),
        customer.id,
        input.channel,
        topic,
        {
          status: input.status,
          source: 'admin',
          sourceDetail: input.source_detail,
          consentText: input.consent_text ?? null,
          addressHash: address ? hashOf(deps, environment.id, address) : null,
        },
      );
      if (changed) {
        await writeAudit(deps.audit, context, {
          operation: 'consent.update',
          action: 'update',
          resource: {
            type: 'messaging_consent',
            id: row.id,
            display: `${input.channel}${topic ? `:${topic.key}` : ''}`,
            parent: { type: 'customer', id: customer.id },
          },
          before: { status: old },
          after: { status: row.status, source_detail: row.source_detail },
        });
      }
      return presentConsent(row, new Map(topic ? [[topic.id, topic]] : []));
    }) satisfies OperationHandler<typeof consentUpdate>,

    // -----------------------------------------------------------------------------------------
    // suppression

    suppressionList: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      let hash: string | null = null;
      if (input.address !== undefined) {
        const channel = input.channel ?? (input.address.includes('@') ? 'email' : 'sms');
        hash = hashOf(deps, environment.id, normalizeAddress(channel, input.address));
      }
      const where = sql.join(
        [
          input.channel ? sql`channel = ${input.channel}` : sql`true`,
          input.reason ? sql`reason = ${input.reason}` : sql`true`,
          hash ? sql`address_hash = ${hash}` : sql`true`,
          input.include_removed ? sql`true` : sql`is_active`,
          list.search ? sql`address_masked ilike ${likeTerm(list.search)}` : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'suppression.list',
        table: sql`suppression_entry`,
        list,
        columns: { id: sql`id`, created_at: sql`created_at` },
        where,
        filter: [input.channel ?? null, input.reason ?? null, hash, input.include_removed ?? false],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.suppressionEntry)
            .where(inArray(schema.suppressionEntry.id, page.ids))
        : [];
      return {
        items: inOrder(page.ids, rows).map(presentSuppression),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof suppressionList>,

    suppressionAdd: (async (input, context) => {
      const environment = environmentOf(context);
      const address = normalizeAddress(input.channel, input.address);
      const { row, created } = await addSuppression(deps, environment.id, actorOf(context), {
        channel: input.channel,
        address,
        reason: input.reason ?? 'manual',
        ...(input.scope ? { scope: input.scope } : {}),
        detail: input.note ? { note: input.note } : {},
      });
      if (created) {
        await writeAudit(deps.audit, context, {
          operation: 'suppression.add',
          action: 'create',
          resource: { type: 'suppression_entry', id: row.id, display: row.address_masked },
          after: row,
        });
      }
      return presentSuppression(row);
    }) satisfies OperationHandler<typeof suppressionAdd>,

    suppressionRemove: (async (input, context) => {
      const environment = environmentOf(context);
      let hash = input.address_hash;
      if (input.address !== undefined)
        hash = hashOf(deps, environment.id, normalizeAddress(input.channel, input.address));
      if (!hash) throw new ApiError({ code: 'REQUIRED', field: 'address' });
      const removed = await removeSuppression(deps, actorOf(context), {
        channel: input.channel,
        hash,
        reason: input.removal_reason,
      });
      if (!removed) throw notFound(input.address !== undefined ? 'address' : 'address_hash');
      await writeAudit(deps.audit, context, {
        operation: 'suppression.remove',
        action: 'update',
        resource: { type: 'suppression_entry', id: removed.id, display: removed.address_masked },
        after: removed,
      });
      return presentSuppression(removed);
    }) satisfies OperationHandler<typeof suppressionRemove>,

    // -----------------------------------------------------------------------------------------
    // storefront

    subscribe: (async (input, context) => {
      const environment = environmentOf(context);
      let customer: CustomerSummary | null;
      if (context.customer) {
        customer = await deps.customers.byId(environment.id, context.customer.customerId);
      } else if (input.channel === 'email') {
        if (!input.email) throw automationError('CONSENT_ADDRESS_MISSING', 'email');
        customer = await deps.customers.ensureByEmail(
          context,
          normalizeAddress('email', input.email, 'email'),
        );
      } else {
        if (!input.phone) throw automationError('CONSENT_ADDRESS_MISSING', 'phone');
        customer = await deps.customers.byPhone(
          environment.id,
          normalizeAddress(input.channel, input.phone, 'phone'),
        );
      }
      if (!customer)
        throw automationError(
          'CONSENT_ADDRESS_MISSING',
          input.channel === 'email' ? 'email' : 'phone',
        );
      const status = await captureConsent(deps, environment.id, actorOf(context), {
        customer,
        channel: input.channel,
        topicKeys: input.topic_keys ?? null,
        source: 'signup_form',
        sourceDetail: input.form_id ?? null,
        consentText: input.consent_text,
        country: input.country ?? null,
      });
      return { status };
    }) satisfies OperationHandler<typeof consentSubscribe>,

    confirm: (async (input, context) => {
      const environment = environmentOf(context);
      const payload = verifyConsentToken(deps.messagingTokenKey, input.token, 'c', deps.now());
      if (!payload || payload.e !== environment.id)
        throw automationError('CONSENT_TOKEN_INVALID', 'token');
      const status = await confirmConsent(deps, environment.id, actorOf(context), payload);
      return { status, channel: payload.ch as schema.ConsentChannel };
    }) satisfies OperationHandler<typeof consentConfirm>,

    preferencesGet: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await shopperOf(context, input.pref_token);
      return preferencesOf(deps, environment.id, customer);
    }) satisfies OperationHandler<typeof preferencesGet>,

    preferencesUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await shopperOf(context, input.pref_token);
      await updatePreferences(deps, environment.id, actorOf(context), customer, input.changes);
      return preferencesOf(deps, environment.id, customer);
    }) satisfies OperationHandler<typeof preferencesUpdate>,

    unsubscribe: (async (input, context) => {
      const environment = environmentOf(context);
      const payload = verifyConsentToken(deps.messagingTokenKey, input.token, 'u', deps.now());
      if (!payload || payload.e !== environment.id)
        throw automationError('UNSUBSCRIBE_TOKEN_INVALID', 'token');
      const unsubscribed = await unsubscribe(deps, environment.id, actorOf(context), payload, {
        ...(input.scope ? { scope: input.scope } : {}),
        source: 'unsubscribe_link',
      });
      return { unsubscribed };
    }) satisfies OperationHandler<typeof consentUnsubscribe>,
  };
}
