import { randomUUID } from 'node:crypto';
import {
  decodePublicId,
  encodePublicId,
  NOTIFICATION_CATALOG,
  notificationTemplateKey,
  type EffectivePreference,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  StaffInbox,
  StaffInboxItem,
  StaffMember,
  StaffMemberDirectory,
} from '../src/automations/notification-ports.js';
import { processTriggers } from '../src/automations/notifications.js';
import type { AutomationDependencies } from '../src/automations/ports.js';
import { seededChannels } from '../src/automations/notification-templates.js';
import { MessageDispatcher } from '../src/automations/sending.js';
import { AUTOMATION_DEPENDENCIES } from '../src/automations/tokens.js';
import { jobContext } from '../src/checkout/auto-complete.js';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import { F19ReferralInviteSender } from '../src/loyalty/invite-sender.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F19.12 transactional notifications (§8.16, §9.6, BR-F19-100…105): the seeded system templates
 * in en/bs/hr/sr, the settings (list, update, reset, BR-F19-103), the dispatch of stored domain
 * events (AC-F19-60 idempotency, BR-F19-105 order language), staff recipients and their channel
 * restrictions (AC-F19-61), manual sends and the double opt-in confirmation (F19.8 port). The
 * email/SMS providers are fake F24 adapters: nothing is sent.
 */

const KEY = 'test-messaging-token-key-0123456789abcdef';
const now = new Date('2026-12-10T10:00:00Z');
const sends: { method: string; input: Json }[] = [];
const fake: Adapter = {
  call(method, _context, input) {
    if (method === 'test_connection') {
      return Promise.resolve({ ok: true, account: { id: 'acct', name: 'Fake' }, warnings: [] });
    }
    if (method === 'health_check') return Promise.resolve({ ok: true });
    if (method === 'create_domain') return Promise.resolve({ status: 'pending', dns_records: [] });
    if (method === 'send_email' || method === 'send_sms') {
      sends.push({ method, input: input as Json });
      return Promise.resolve({ provider_message_id: `pm-${String(sends.length)}`, accepted: true });
    }
    return Promise.resolve({});
  },
};

// Staff: one unrestricted owner, one member limited to the PL channel (AC-F19-61).
const owner = randomUUID();
const plOnly = randomUUID();
let plChannel: { uuid: string; id: string };
let deChannel: { uuid: string; id: string };
const members: StaffMember[] = [];
const directory: StaffMemberDirectory = {
  members: () => Promise.resolve(members),
  preferences: () => Promise.resolve(new Map<string, EffectivePreference>()),
};
const inbox: StaffInboxItem[] = [];
const staffInbox: StaffInbox = {
  deliver: (item) => {
    inbox.push(item);
    return Promise.resolve(true);
  },
};

const options = {
  messagingTokenKey: KEY,
  trackingHost: 't.platform.test',
  now: () => now,
  confirmSubscription: () => Promise.resolve(),
  staffMembers: directory,
  staffInbox,
};

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type ChannelSetting = {
  channel: string;
  is_enabled: boolean;
  is_default: boolean;
  template_key: string | null;
  delay_seconds: number;
  deliverable: boolean;
  version: number;
};
type Setting = { notification_key: string; group: string; channels: ChannelSetting[] };

let app: CatalogApp;
let admin: string;
let reader: string;
const deps = () =>
  app.app.get<symbol, AutomationDependencies>(AUTOMATION_DEPENDENCIES, { strict: false });
const dispatcher = () => app.app.get(MessageDispatcher, { strict: false });
const environment = () => ({
  id: app.env.id,
  organizationId: app.orgId,
  storeId: app.env.storeId,
  kind: 'production' as const,
});

const money = (gross: string) => ({ net: gross, gross, tax: '0.00' });

function orderSnapshot(fields: {
  email: string;
  locale: string;
  channel: { uuid: string; id: string };
  total?: string;
}) {
  const id = randomUUID();
  const total = fields.total ?? '45.00';
  return {
    id: encodePublicId('ord', id),
    number: `10${String(Math.floor(Math.random() * 9000) + 1000)}`,
    status: 'unconfirmed',
    currency: 'BAM',
    channel: { id: fields.channel.id, code: 'X', currency: 'BAM' },
    customer: null,
    customer_email: fields.email,
    customer_locale: fields.locale,
    lines: [
      {
        product_name: 'Majica',
        variant_name: 'M',
        translated_product_name: null,
        translated_variant_name: null,
        sku: 'TS-M',
        quantity: 1,
        quantity_cancelled: 0,
        quantity_fulfilled: 0,
        product_id: null,
        unit_price: money(total),
        total_price: money(total),
      },
    ],
    discounts: [],
    totals: {
      subtotal: money(total),
      shipping: money('0.00'),
      total: money(total),
      tax: '0.00',
    },
    payment: { total_charged: '0.00', amount_due: total, payment_method_summary: null },
    placed_at: now.toISOString(),
    paid_at: null,
  };
}

/** What the worker's automation consumer stores for one outbox event. */
async function storeEvent(
  type: string,
  data: Json,
  channelUuid: string | null,
  eventId = randomUUID(),
) {
  await app.inEnvironment(() =>
    db
      .insert(schema.notificationTrigger)
      .values({
        environment_id: app.env.id,
        event_id: eventId,
        event_type: type,
        subject_type: type.split('.')[0] ?? 'order',
        subject_id: typeof data['id'] === 'string' ? data['id'] : null,
        channel_id: channelUuid,
        data,
        occurred_at: now,
      })
      .onConflictDoNothing(),
  );
  return eventId;
}

const drain = () => app.inEnvironment(() => processTriggers(deps(), dispatcher(), environment()));

const messagesFor = (key: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.message)
      .where(sql`${schema.message.notification_key} = ${key}`),
  );

beforeAll(async () => {
  const adapters = new AdapterRegistry();
  for (const key of ['amazon_ses', 'twilio_sms']) adapters.register(key, fake);
  app = await startCatalogApp({
    slug: 'notifications',
    integrations: { adapters },
    automations: options,
  });
  admin = await app.seedKey([
    'templates:read',
    'templates:write',
    'templates:delete',
    'customers:read',
    'customers:write',
    'messages:read',
    'messages:read_content',
    'messages:configure',
    'messages:manage_consent',
    'messages:send_transactional',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  reader = await app.seedKey(['messages:read']);
  plChannel = await app.seedChannel('PL', 'BAM');
  deChannel = await app.seedChannel('DE', 'BAM');
  members.push(
    {
      userId: owner,
      email: 'owner@shop.test',
      locale: 'bs',
      permissions: new Set(['orders:read']),
      channelIds: null,
      roleIds: [],
    },
    {
      userId: plOnly,
      email: 'pl@shop.test',
      locale: 'en',
      permissions: new Set(['orders:read']),
      channelIds: [plChannel.uuid],
      roleIds: [],
    },
  );
  const ses = ok<{ id: string }>(
    await app.call(admin, 'POST', '/integration-connection', {
      name: 'ses',
      definition_key: 'amazon_ses',
      mode: 'live',
      credentials: {
        access_key_id: 'AKIAFAKE',
        secret_access_key: 'secretfake',
        region: 'eu-central-1',
      },
    }),
    201,
  ).id;
  const config = ok<{ id: string }>(
    await app.call(admin, 'POST', '/messaging-channel-config', {
      channel: 'email',
      integration_connection_id: ses,
      name: 'SES',
    }),
    201,
  ).id;
  ok(
    await app.call(admin, 'POST', '/sender-identity', {
      channel: 'email',
      from_email: 'hello@shop.test',
      from_name: 'Shop',
      channel_config_id: config,
      is_default: true,
    }),
    201,
  );
  await app.inEnvironment(() =>
    db.update(schema.senderIdentity).set({ verification_status: 'verified' }),
  );
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('catalog and seeded templates (§8.16, BR-F19-100)', () => {
  it('lists every catalog notification with its seeded system templates', async () => {
    const listed = ok<{ items: Setting[]; email_provider_missing: boolean }>(
      await app.call(reader, 'GET', '/notification-setting'),
    );
    expect(listed.email_provider_missing).toBe(false);
    expect(listed.items.map((i) => i.notification_key)).toEqual(
      NOTIFICATION_CATALOG.map((e) => e.key),
    );
    const confirmation = listed.items.find((i) => i.notification_key === 'order.confirmation');
    const email = confirmation?.channels.find((c) => c.channel === 'email');
    expect(email).toMatchObject({
      is_enabled: true,
      is_default: true,
      deliverable: true,
      template_key: notificationTemplateKey('order.confirmation', 'email'),
    });
    const shipped = listed.items.find((i) => i.notification_key === 'order.fulfillment_shipped');
    expect(shipped?.channels.find((c) => c.channel === 'sms')?.deliverable).toBe(false);

    const templates = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.messageTemplate)
        .where(sql`is_system`),
    );
    const expected = NOTIFICATION_CATALOG.reduce((n, entry) => n + seededChannels(entry).length, 0);
    expect(templates).toHaveLength(expected);
    // Every seeded version is published, lint-clean and has the four store languages.
    const versions = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.messageTemplateVersion)
        .where(sql`status = 'published'`),
    );
    expect(versions).toHaveLength(expected);
    for (const version of versions) {
      expect(Object.keys(version.contents as Json).sort()).toEqual(['bs', 'en', 'hr', 'sr']);
      const errors = version.lint.errors;
      expect(errors, JSON.stringify(errors)).toEqual([]);
    }
    // System templates stay protected and can be reset to the seeded version.
    const template = templates.find(
      (t) => t.key === notificationTemplateKey('order.cancelled', 'email'),
    ) as schema.MessageTemplateRow;
    const id = encodePublicId('tpl', template.id);
    expect(errorOf(await app.call(admin, 'DELETE', `/template/${id}`))?.code).toBe(
      'TEMPLATE_SYSTEM_PROTECTED',
    );
    const reset = ok<{ version_number: number; status: string }>(
      await app.call(admin, 'POST', `/template/${id}/reset-to-default`, {}),
    );
    expect(reset).toMatchObject({ version_number: 2, status: 'published' });
  });
});

describe('settings (§5.28, §9.6)', () => {
  it('updates, overrides per sales channel and resets a setting', async () => {
    const updated = ok<Setting>(
      await app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'order.fulfillment_shipped',
        channel: 'email',
        delay_seconds: 600,
        bcc_emails: ['archive@shop.test'],
      }),
    );
    expect(updated.channels.find((c) => c.channel === 'email')).toMatchObject({
      is_default: false,
      delay_seconds: 600,
      version: 1,
    });
    const override = ok<Setting & { overridden_sales_channel_ids: string[] }>(
      await app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'order.fulfillment_shipped',
        channel: 'email',
        sales_channel_id: deChannel.id,
        is_enabled: false,
      }),
    );
    expect(override.channels.find((c) => c.channel === 'email')?.is_enabled).toBe(false);
    expect(override.overridden_sales_channel_ids).toEqual([deChannel.id]);
    // Staff-only and customer-only fields.
    expect(
      errorOf(
        await app.call(admin, 'PATCH', '/notification-setting', {
          notification_key: 'order.confirmation',
          channel: 'email',
          staff_recipients: { emails: ['x@shop.test'] },
        }),
      )?.field,
    ).toBe('staff_recipients');
    const reset = ok<Setting>(
      await app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'order.fulfillment_shipped',
        channel: 'email',
        reset: true,
      }),
    );
    expect(reset.channels.find((c) => c.channel === 'email')).toMatchObject({
      is_default: true,
      delay_seconds: 0,
    });
    expect(
      (
        await app.call(reader, 'PATCH', '/notification-setting', {
          notification_key: 'order.cancelled',
          channel: 'email',
          is_enabled: false,
        })
      ).status,
    ).toBe(403);
  });

  it('BR-F19-103: switching off the order confirmation needs confirmation', async () => {
    const refused = await app.call(admin, 'PATCH', '/notification-setting', {
      notification_key: 'order.confirmation',
      channel: 'email',
      is_enabled: false,
    });
    expect(errorOf(refused)?.field).toBe('confirm_disable');
    const done = ok<Setting>(
      await app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'order.confirmation',
        channel: 'email',
        is_enabled: false,
        confirm_disable: true,
      }),
    );
    expect(done.channels.find((c) => c.channel === 'email')?.is_enabled).toBe(false);
    ok(
      await app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'order.confirmation',
        channel: 'email',
        reset: true,
      }),
    );
  });
});

describe('dispatch of domain events (§8.16)', () => {
  it('AC-F19-60: a duplicate order.created sends one confirmation, in the order language', async () => {
    const email = `ana.${String(Date.now())}@example.com`;
    const order = orderSnapshot({ email, locale: 'bs-BA', channel: plChannel });
    // The consumer receives the same outbox event twice.
    const eventId = await storeEvent('order.created', order, plChannel.uuid);
    await storeEvent('order.created', order, plChannel.uuid, eventId);
    await drain();
    // Even a re-processed trigger does not send again (idempotency key per event and recipient).
    await app.inEnvironment(() =>
      db
        .update(schema.notificationTrigger)
        .set({ status: 'pending' })
        .where(sql`event_id = ${eventId}`),
    );
    await drain();
    const mine = sends.filter((s) => JSON.stringify(s.input['to']).includes(email));
    expect(mine).toHaveLength(1);
    const input = mine[0]?.input as { subject?: string; html?: string };
    expect(input.subject).toBe(`Narudžba #${order.number} je potvrđena`);
    expect(input.html).toContain('Majica');
    const rows = (await messagesFor('order.confirmation')).filter((r) =>
      r.locale?.startsWith('bs'),
    );
    expect(rows).toHaveLength(1);
  });

  it('an invoice goes to the address it was sent to, also for a draft order', async () => {
    const to = `books.${String(Date.now())}@example.com`;
    // `order.get` does not know a draft: the event brings what the message needs.
    const order = {
      id: encodePublicId('ord', randomUUID()),
      number: 'D-17',
      customer_locale: 'bs',
    };
    const invoice = { id: encodePublicId('oin', randomUUID()), order_id: order.id };
    await storeEvent('order.invoice.issued', invoice, plChannel.uuid);
    await storeEvent('order.invoice.sent', { ...invoice, sent_to: to, order }, plChannel.uuid);
    await drain();
    const mine = sends.filter((s) => JSON.stringify(s.input['to']).includes(to));
    expect(mine).toHaveLength(1);
    expect((mine[0]?.input as { subject?: string }).subject).toBe('Račun za narudžbu #D-17');
  });

  it('a delayed notification is scheduled, a disabled one is skipped', async () => {
    ok(
      await app.call(admin, 'PATCH', '/notification-setting', {
        notification_key: 'order.cancelled',
        channel: 'email',
        delay_seconds: 300,
      }),
    );
    const email = `cancel.${String(Date.now())}@example.com`;
    const order = {
      ...orderSnapshot({ email, locale: 'en', channel: plChannel }),
      status: 'cancelled',
    };
    await storeEvent('order.cancelled', order, plChannel.uuid);
    await drain();
    const [row] = (await messagesFor('order.cancelled')).slice(-1);
    expect(row?.status).toBe('scheduled');
    expect(row?.scheduled_for?.toISOString()).toBe(new Date(now.getTime() + 300_000).toISOString());

    // Fulfillment the merchant chose not to announce: no customer message.
    const before = (await messagesFor('order.fulfillment_shipped')).length;
    await storeEvent(
      'order.fulfillment.shipped',
      {
        fulfillment: {
          id: 'ful_x',
          carrier: 'BH Pošta',
          tracking_number: 'RR1',
          notify_customer: false,
        },
        order: { id: order.id, number: order.number, status: 'fulfilled' },
      },
      plChannel.uuid,
    );
    await drain();
    expect(await messagesFor('order.fulfillment_shipped')).toHaveLength(before);
    const failed = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.notificationTrigger)
        .where(sql`status <> 'processed'`),
    );
    expect(failed).toEqual([]);
  });

  it('AC-F19-61: a member restricted to PL gets no new-order alert for a DE order', async () => {
    inbox.length = 0;
    const de = orderSnapshot({
      email: `de.${String(Date.now())}@example.com`,
      locale: 'en',
      channel: deChannel,
    });
    await storeEvent('order.created', de, deChannel.uuid);
    await drain();
    const deUsers = inbox
      .filter((i) => i.notificationKey === 'staff.new_order')
      .map((i) => i.userId);
    expect(deUsers).toEqual([owner]);

    inbox.length = 0;
    const pl = orderSnapshot({
      email: `pl.${String(Date.now())}@example.com`,
      locale: 'en',
      channel: plChannel,
    });
    await storeEvent('order.created', pl, plChannel.uuid);
    await drain();
    const plUsers = inbox
      .filter((i) => i.notificationKey === 'staff.new_order')
      .map((i) => i.userId)
      .sort();
    expect(plUsers).toEqual([owner, plOnly].sort());
    expect(inbox[0]?.title).toContain(pl.number);
  });
});

describe('loyalty and referrals (F20.11)', () => {
  const htmlFor = (email: string) =>
    sends
      .filter((send) => JSON.stringify(send.input['to']).includes(email))
      .map((send) => String(send.input['html']));

  it('sends a member their reward code and the referrer their reward', async () => {
    const email = 'anna.referrer@example.com';
    const made = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer', { email, first_name: 'Anna' }),
      201,
    );
    const reward = {
      customer_id: made.id,
      reward_type: 'voucher',
      points: null,
      amount: null,
      voucher_code: 'REF-ANNA-1',
    };
    await storeEvent('loyalty.points_redeemed', { ...reward, voucher_code: null }, null);
    await storeEvent('referral.rewarded', { ...reward, party: 'referee' }, null);
    await drain();
    expect(htmlFor(email)).toEqual([]);

    await storeEvent('referral.rewarded', { ...reward, party: 'referrer' }, null);
    await storeEvent('loyalty.points_redeemed', { ...reward, voucher_code: 'LOY-ANNA-2' }, null);
    await drain();
    const html = htmlFor(email);
    expect(html).toHaveLength(2);
    expect(html.join()).toContain('REF-ANNA-1');
    expect(html.join()).toContain('LOY-ANNA-2');
  });

  it('invites a friend with the referrer’s words as plain text', async () => {
    const email = 'friend@example.com';
    await app.inEnvironment(() =>
      new F19ReferralInviteSender(deps()).send(
        jobContext({
          id: app.env.id,
          organization_id: app.orgId,
          store_id: app.env.storeId,
          type: 'production',
        }),
        {
          id: randomUUID(),
          email,
          channelId: plChannel.uuid,
          locale: 'bs',
          referrerName: 'Anna',
          message: '<b>Treniraj</b> sa mnom',
          inviteUrl: 'https://shop.test/?ref=ANNA-FIT',
          reward: {
            type: 'store_credit',
            points: null,
            amount: { amount: '5.00', currency: 'BAM' },
          },
        },
      ),
    );
    const [message] = await messagesFor('referral.invitation');
    expect(message).toMatchObject({ message_class: 'transactional', locale: 'bs' });
    await app.inEnvironment(() => dispatcher().dispatchOne(environment(), message?.id ?? ''));
    const [html] = htmlFor(email);
    expect(html).toContain('Prihvati poziv');
    expect(html).toContain('&lt;b&gt;Treniraj&lt;/b&gt;');
    expect(html).toMatch(/5,00\sKM/);
  });
});

describe('manual sends and ports', () => {
  it('notification.send_manual resends to a customer', async () => {
    const customer = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer', {
        email: `manual.${String(Date.now())}@example.com`,
        first_name: 'Ana',
      }),
      201,
    );
    const message = ok<{ notification_key: string; status: string; locale: string }>(
      await app.call(admin, 'POST', '/notification/send-manual', {
        notification_key: 'account.welcome',
        subject_id: customer.id,
      }),
    );
    expect(message).toMatchObject({ notification_key: 'account.welcome', status: 'sent' });
    expect(
      errorOf(
        await app.call(admin, 'POST', '/notification/send-manual', {
          notification_key: 'staff.new_order',
          subject_id: customer.id,
        }),
      )?.field,
    ).toBe('notification_key');
  });

  it('F19.8: the double opt-in confirmation goes out as a notification', async () => {
    const email = `doi.${String(Date.now())}@example.com`;
    const before = sends.length;
    await app.inEnvironment(() =>
      deps().consentNotifications.sendConfirmation({
        environmentId: app.env.id,
        customerId: randomUUID(),
        channel: 'email',
        address: email,
        topicKeys: ['promotions'],
        token: `tok-${String(Date.now())}`,
        confirmUrl: 'https://t.platform.test/confirm/abc',
        locale: 'sr',
      }),
    );
    expect(sends.length).toBe(before + 1);
    const input = sends.at(-1)?.input as { subject: string; html: string };
    expect(input.subject).toBe('Potvrdite pretplatu');
    expect(input.html).toContain('https://t.platform.test/confirm/abc');
  });
});

describe('consent follows the address (BR-F19-75, F19.35)', () => {
  it('resets consent given for the old email when the customer changes it', async () => {
    const made = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer', { email: 'old.address@example.com' }),
      201,
    );
    const uuid = decodePublicId('cus', made.id) as string;
    ok(
      await app.call(admin, 'POST', '/consent/update', {
        customer_id: made.id,
        channel: 'email',
        status: 'subscribed',
        source_detail: 'asked at the till',
      }),
    );
    const statuses = () =>
      app.inEnvironment(async () => {
        const rows = await db
          .select()
          .from(schema.messagingConsent)
          .where(sql`${schema.messagingConsent.customer_id} = ${uuid}`);
        return rows.map((row) => [row.status, row.source]);
      });
    // An update that keeps the email changes nothing.
    await storeEvent('customer.updated', { id: made.id }, null);
    await drain();
    expect(await statuses()).toEqual([['subscribed', 'admin']]);
    ok(await app.call(admin, 'PATCH', `/customer/${made.id}`, { email: 'new@example.com' }));
    await storeEvent('customer.updated', { id: made.id }, null);
    await drain();
    expect(await statuses()).toEqual([['not_set', 'address_changed']]);
  });
});

describe('erasure (AC-F19-08, F19.35)', () => {
  it('removes profile attributes, addresses, IPs and bodies but keeps consent and suppression', async () => {
    const email = 'erase.me@example.com';
    const made = ok<{ id: string }>(await app.call(admin, 'POST', '/customer', { email }), 201);
    const uuid = decodePublicId('cus', made.id) as string;
    ok(
      await app.call(admin, 'POST', '/consent/update', {
        customer_id: made.id,
        channel: 'email',
        status: 'subscribed',
        source_detail: 'asked at the till',
      }),
    );
    await app.inEnvironment(async () => {
      await db
        .insert(schema.customerProfile)
        .values({ environment_id: app.env.id, customer_id: uuid, attributes: { size: 'L' } })
        .onConflictDoNothing();
      await db.insert(schema.suppressionEntry).values({
        environment_id: app.env.id,
        channel: 'email',
        address_hash: 'hash-of-erase-me',
        address_masked: 'e***@example.com',
        scope: 'all',
        reason: 'manual',
      });
      const [sent] = await db
        .insert(schema.message)
        .values({
          environment_id: app.env.id,
          channel: 'email',
          message_class: 'marketing',
          audience: 'customer',
          customer_id: uuid,
          to_address: email,
          subject: 'Hello Ana',
          source_type: 'api',
          status: 'sent',
          idempotency_key: randomUUID(),
        })
        .returning();
      await db.insert(schema.messageContent).values({
        environment_id: app.env.id,
        message_id: sent?.id as string,
        html: '<p>Ana</p>',
      });
    });

    await storeEvent('customer.deleted', { id: made.id, email, erased: true }, null);
    await drain();

    await app.inEnvironment(async () => {
      const mine = sql`customer_id = ${uuid}`;
      expect(await db.select().from(schema.customerProfile).where(mine)).toEqual([]);
      const [consent] = await db.select().from(schema.messagingConsent).where(mine);
      expect(consent).toMatchObject({
        status: 'subscribed',
        address_hash: null,
        ip_address: null,
        user_agent: null,
      });
      const [message] = await db.select().from(schema.message).where(mine);
      expect(message).toMatchObject({ to_address: null, subject: null });
      expect(
        await db
          .select()
          .from(schema.messageContent)
          .where(sql`message_id = ${message?.id as string}`),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(schema.suppressionEntry)
          .where(sql`address_hash = 'hash-of-erase-me'`),
      ).toHaveLength(1);
      const triggers = await db
        .select()
        .from(schema.notificationTrigger)
        .where(sql`subject_id = ${made.id}`);
      expect(JSON.stringify(triggers.map((row) => row.data))).not.toContain(email);
    });
  });
});
