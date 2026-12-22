// A running API set up for the automation tests (F19.13–F19.15): a fake email provider with a
// verified sender, published templates, the promotions topic and a clock the test moves.
import { decodePublicId } from '@commerce/contracts';
import { db, schema } from '@commerce/db';
import { expect } from 'vitest';
import { AdapterRegistry, type Adapter } from '../../src/integrations/adapters.js';
import type { JourneysModuleOptions } from '../../src/journeys/journeys.module.js';
import { startCatalogApp, type CatalogApp, type Json } from './catalog-app.js';

export type Sent = { input: Json };
type Result = { status: number; body: Json };

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
export function ok<T = Json>(result: Result, status = 200): T {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
}

/** A fake email provider and a clock: what to start the API with. */
export function fakeMessaging(start: Date) {
  const clock = { now: start };
  const sends: Sent[] = [];
  const fake: Adapter = {
    call(method, _context, input) {
      if (method === 'test_connection') {
        return Promise.resolve({ ok: true, account: { id: 'acct', name: 'Fake' }, warnings: [] });
      }
      if (method === 'health_check') return Promise.resolve({ ok: true });
      if (method === 'create_domain')
        return Promise.resolve({ status: 'pending', dns_records: [] });
      if (method === 'send_email') {
        sends.push({ input: input as Json });
        return Promise.resolve({
          provider_message_id: `pm-${String(sends.length)}`,
          accepted: true,
        });
      }
      return Promise.resolve({});
    },
  };
  const adapters = new AdapterRegistry();
  adapters.register('amazon_ses', fake);
  const automations = {
    messagingTokenKey: 'test-messaging-token-key-0123456789abcdef',
    trackingHost: 't.platform.test',
    now: () => clock.now,
    confirmSubscription: () => Promise.resolve(),
  };
  return { clock, sends, options: { integrations: { adapters }, automations } };
}

export const MESSAGING_PERMISSIONS = [
  'templates:read',
  'templates:write',
  'customers:read',
  'customers:write',
  'messages:read',
  'messages:read_content',
  'messages:configure',
  'messages:manage_consent',
  'messages:manage_suppressions',
  'integrations:read',
  'integrations:write',
  'integrations:manage_credentials',
  'automations:read',
  'automations:write',
  'automations:publish',
  'automations:delete',
  'automations:manage_enrollments',
];

/** A verified sender, the promotions topic and helpers for templates and subscribed customers. */
export async function setUpMessaging(
  app: Pick<CatalogApp, 'call' | 'inEnvironment'>,
  admin: string,
) {
  const connection = ok<{ id: string }>(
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
      integration_connection_id: connection,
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
  const topics = ok<{ items: { id: string; key: string }[] }>(
    await app.call(admin, 'GET', '/subscription-topic'),
  ).items;
  const promotions = topics.find((topic) => topic.key === 'promotions')?.id ?? '';

  /** A published marketing email; `body` is placed before the legal footer. */
  async function template(key: string, body: string, subject = key): Promise<string> {
    const made = ok<{ id: string }>(
      await app.call(admin, 'POST', '/template', {
        name: key,
        key,
        channel: 'email',
        category: 'marketing',
      }),
      201,
    );
    ok(
      await app.call(admin, 'POST', `/template/${made.id}/draft-save`, {
        default_locale: 'en',
        contents: {
          en: {
            subject,
            preheader: null,
            body: {
              type: 'code',
              html: `<html><body>${body}<p>{{ store.address }} <a href="{{ links.unsubscribe_url }}">Unsubscribe</a></p></body></html>`,
            },
            text: null,
          },
        },
      }),
    );
    ok(await app.call(admin, 'POST', `/template/${made.id}/publish`, {}));
    return made.id;
  }

  let sequence = 0;
  async function customer(subscribed = true) {
    const email = `shopper.${String((sequence += 1))}.${String(Date.now())}@example.com`;
    const id = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer', { email, first_name: 'Ana' }),
      201,
    ).id;
    if (subscribed) {
      ok(
        await app.call(admin, 'POST', '/consent/update', {
          customer_id: id,
          channel: 'email',
          topic_id: promotions,
          status: 'subscribed',
          source_detail: 'test',
        }),
      );
    }
    return { id, uuid: decodePublicId('cus', id) ?? '', email };
  }

  return { promotions, template, customer };
}

export async function startJourneyApp(
  slug: string,
  journeys: JourneysModuleOptions = {},
  permissions: string[] = [],
) {
  const fake = fakeMessaging(new Date('2026-12-10T10:00:00Z'));
  const { clock, sends } = fake;
  const app: CatalogApp = await startCatalogApp({
    slug,
    ...fake.options,
    journeys,
  });
  const admin = await app.seedKey([...MESSAGING_PERMISSIONS, ...permissions]);

  const messaging = await setUpMessaging(app, admin);

  return { app, admin, clock, sends, ...messaging };
}
export type JourneyApp = Awaited<ReturnType<typeof startJourneyApp>>;
