import { decodePublicId } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveSender, verificationTick } from '../src/automations/messaging.js';
import type { DnsResolver, SenderAlert } from '../src/automations/messaging-ports.js';
import { resolveAutomationDependencies } from '../src/automations/ports.js';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F19.7 providers and sender identities: channel configs bound to F24 connections (§5.19, §9.8),
 * sender identities with their DNS records and §7.6 verification, tracking domains (§8.12.4),
 * the verification job and sender resolution (AC-F19-52). DNS and providers are fakes.
 */

class FakeDns implements DnsResolver {
  readonly zone = new Map<string, { txt: string[]; cname: string[]; mx: string[] }>();
  #entry(host: string) {
    const key = host.toLowerCase();
    let entry = this.zone.get(key);
    if (!entry) {
      entry = { txt: [], cname: [], mx: [] };
      this.zone.set(key, entry);
    }
    return entry;
  }
  publish(type: 'TXT' | 'CNAME' | 'MX', host: string, value: string) {
    const entry = this.#entry(host);
    if (type === 'TXT') entry.txt.push(value);
    else if (type === 'CNAME') entry.cname.push(value.toLowerCase());
    else entry.mx.push(value.split(' ').at(-1) as string);
  }
  remove(host: string) {
    this.zone.delete(host.toLowerCase());
  }
  txt(host: string) {
    return Promise.resolve(this.zone.get(host.toLowerCase())?.txt ?? []);
  }
  cname(host: string) {
    return Promise.resolve(this.zone.get(host.toLowerCase())?.cname ?? []);
  }
  mx(host: string) {
    return Promise.resolve(this.zone.get(host.toLowerCase())?.mx ?? []);
  }
}

const dns = new FakeDns();
const alerts: SenderAlert[] = [];
let now = new Date('2026-12-01T10:00:00Z');
let healthFails = false;

const fake: Adapter = {
  call(method, _context, input) {
    if (method === 'test_connection') {
      return Promise.resolve({ ok: true, account: { id: 'acct', name: 'Fake' }, warnings: [] });
    }
    if (method === 'health_check') {
      return Promise.resolve(
        healthFails
          ? { error: { code: 'AUTH_FAILED', message: 'Bad key.', retryable: false } }
          : { ok: true },
      );
    }
    if (method === 'create_domain') {
      const domain = (input as { domain: string }).domain;
      return Promise.resolve({
        status: 'pending',
        dns_records: [
          {
            type: 'CNAME',
            host: `k1._domainkey.${domain}`,
            value: 'k1.dkim.amazonses.com',
            purpose: 'dkim',
            verified: false,
          },
          {
            type: 'MX',
            host: `mail.${domain}`,
            value: '10 feedback-smtp.eu-central-1.amazonses.com',
            purpose: 'return_path',
            verified: false,
          },
        ],
      });
    }
    return Promise.resolve({});
  },
};

let app: CatalogApp;
let admin: string;
let reader: string;
const deps = () =>
  resolveAutomationDependencies({
    dns,
    senderAlerts: { send: (alert) => Promise.resolve(void alerts.push(alert)) },
    now: () => now,
    trackingHost: 't.platform.test',
  });

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Identity = {
  id: string;
  verification_status: string;
  dns_records: { type: string; host: string; value: string; purpose: string; status: string }[];
  dmarc_policy: string | null;
  is_default: boolean;
};

async function connection(definition: string, credentials: Json): Promise<string> {
  const made = ok<{ id: string }>(
    await app.call(admin, 'POST', '/integration-connection', {
      name: `${definition} ${String(Date.now())}`,
      definition_key: definition,
      mode: 'live',
      credentials,
    }),
    201,
  );
  return made.id;
}

function publishAll(identity: Identity) {
  for (const record of identity.dns_records)
    dns.publish(record.type as 'TXT', record.host, record.value);
}

let ses: string;
let smtp: string;
let twilio: string;
let sesConfig: string;

beforeAll(async () => {
  const adapters = new AdapterRegistry();
  for (const key of ['amazon_ses', 'smtp', 'twilio_sms']) adapters.register(key, fake);
  const options = deps();
  app = await startCatalogApp({
    slug: 'messaging-providers',
    integrations: { adapters },
    automations: {
      dns: options.dns,
      senderAlerts: options.senderAlerts,
      now: options.now,
      trackingHost: options.trackingHost,
    },
  });
  admin = await app.seedKey([
    'messages:read',
    'messages:configure',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  reader = await app.seedKey(['messages:read']);
  ses = await connection('amazon_ses', {
    access_key_id: 'AKIAFAKE',
    secret_access_key: 'secretfake',
    region: 'eu-central-1',
  });
  smtp = await connection('smtp', {
    host: 'smtp.example.test',
    port: '587',
    security: 'starttls',
    username: 'u',
    password: 'p',
  });
  twilio = await connection('twilio_sms', { account_sid: 'ACfake', auth_token: 'tokenfake' });
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('messaging channel configs', () => {
  it('binds a connection and derives the provider; the first config is the default', async () => {
    const created = ok(
      await app.call(admin, 'POST', '/messaging-channel-config', {
        channel: 'email',
        integration_connection_id: ses,
        name: 'SES – all',
        tracking_domain: 'click.shop.test',
      }),
      201,
    );
    expect(created).toMatchObject({
      provider: 'ses',
      purpose: 'all',
      is_default: true,
      status: 'active',
      rate_limit_per_second: '14.00',
      tracking_domain_status: 'pending',
      tracking_domain_target: 't.platform.test',
    });
    sesConfig = created['id'] as string;
    const sms = ok(
      await app.call(admin, 'POST', '/messaging-channel-config', {
        channel: 'sms',
        integration_connection_id: twilio,
        name: 'Twilio',
      }),
      201,
    );
    expect(sms).toMatchObject({ provider: 'twilio', is_default: true });
    expect((sms['sms_settings'] as Json)['max_segments']).toBe(3);
  });

  it('rejects a connection of another channel and a reader', async () => {
    const mismatch = await app.call(admin, 'POST', '/messaging-channel-config', {
      channel: 'sms',
      integration_connection_id: ses,
      name: 'Wrong',
    });
    expect(errorOf(mismatch)).toMatchObject({
      code: 'INVALID',
      field: 'integration_connection_id',
    });
    const denied = await app.call(reader, 'POST', '/messaging-channel-config', {
      channel: 'email',
      integration_connection_id: smtp,
      name: 'Denied',
    });
    expect(denied.status).toBe(403);
  });

  it('moves the default flag within channel and purpose', async () => {
    const second = ok(
      await app.call(admin, 'POST', '/messaging-channel-config', {
        channel: 'email',
        integration_connection_id: smtp,
        name: 'SMTP relay',
        settings: { spf_include: 'spf.relay.test' },
      }),
      201,
    );
    expect(second['is_default']).toBe(false);
    const promoted = ok(
      await app.call(admin, 'PATCH', `/messaging-channel-config/${second['id'] as string}`, {
        is_default: true,
      }),
    );
    expect(promoted['is_default']).toBe(true);
    const first = ok(await app.call(admin, 'GET', `/messaging-channel-config/${sesConfig}`));
    expect(first['is_default']).toBe(false);
    ok(
      await app.call(admin, 'PATCH', `/messaging-channel-config/${sesConfig}`, {
        is_default: true,
      }),
    );
    const list = ok<{ items: Json[] }>(
      await app.call(reader, 'GET', '/messaging-channel-config?channel=email'),
    );
    expect(list.items.filter((item) => item['is_default'])).toHaveLength(1);
  });

  it('records the health check and marks a failing provider as error', async () => {
    const good = ok(await app.call(admin, 'POST', `/messaging-channel-config/${sesConfig}/test`));
    expect(good['ok']).toBe(true);
    healthFails = true;
    const bad = ok<{ ok: boolean; error: Json; config: Json }>(
      await app.call(admin, 'POST', `/messaging-channel-config/${sesConfig}/test`),
    );
    healthFails = false;
    expect(bad.ok).toBe(false);
    expect(bad.error['code']).toBe('AUTH_FAILED');
    expect(bad.config['status']).toBe('error');
    expect((bad.config['health'] as Json)['last_error']).toBe('Bad key.');
    const again = ok<{ config: Json }>(
      await app.call(admin, 'POST', `/messaging-channel-config/${sesConfig}/test`),
    );
    expect(again.config['status']).toBe('active');
  });

  it('verifies the tracking domain CNAME', async () => {
    const before = ok(await app.call(admin, 'POST', `/tracking-domain/${sesConfig}/verify`));
    expect(before['status']).toBe('pending');
    dns.publish('CNAME', 'click.shop.test', 't.platform.test');
    const after = ok(await app.call(admin, 'POST', `/tracking-domain/${sesConfig}/verify`));
    expect(after).toMatchObject({ status: 'verified', target: 't.platform.test' });
  });
});

describe('sender identities', () => {
  let main: Identity;
  let promo: Identity;

  it('asks a domain-managing provider for its records and adds DMARC', async () => {
    main = ok<Identity>(
      await app.call(admin, 'POST', '/sender-identity', {
        channel: 'email',
        from_email: 'hello@shop.test',
        from_name: 'Shop',
        channel_config_id: sesConfig,
      }),
      201,
    );
    expect(main.verification_status).toBe('pending');
    expect(main.is_default).toBe(true);
    expect(main.dns_records.map((record) => record.purpose).sort()).toEqual([
      'dkim',
      'dmarc',
      'return_path',
    ]);
    const duplicate = await app.call(admin, 'POST', '/sender-identity', {
      channel: 'email',
      from_email: 'HELLO@shop.test',
    });
    expect(errorOf(duplicate)).toMatchObject({ code: 'UNIQUE', field: 'from_email' });
  });

  it('gives an SMTP identity an ownership record and the relay SPF include', async () => {
    const smtpConfigs = ok<{ items: Json[] }>(
      await app.call(admin, 'GET', '/messaging-channel-config?channel=email'),
    ).items.filter((item) => item['provider'] === 'smtp');
    promo = ok<Identity>(
      await app.call(admin, 'POST', '/sender-identity', {
        channel: 'email',
        from_email: 'promo@deals.test',
        channel_config_id: smtpConfigs[0]?.['id'],
      }),
      201,
    );
    const purposes = promo.dns_records.map((record) => record.purpose).sort();
    expect(purposes).toEqual(['dmarc', 'spf', 'verification']);
    expect(promo.dns_records.find((record) => record.purpose === 'spf')?.value).toBe(
      'v=spf1 include:spf.relay.test ~all',
    );
    expect(promo.is_default).toBe(false);
  });

  it('verifies once every required record is published', async () => {
    const pending = ok<Identity>(
      await app.call(admin, 'POST', `/sender-identity/${main.id}/verify`),
    );
    expect(pending.verification_status).toBe('pending');
    publishAll(main);
    const dmarc = main.dns_records.find((record) => record.purpose === 'dmarc');
    dns.remove(dmarc?.host as string);
    dns.publish('TXT', dmarc?.host as string, 'v=DMARC1; p=quarantine');
    const verified = ok<Identity>(
      await app.call(admin, 'POST', `/sender-identity/${main.id}/verify`),
    );
    expect(verified.verification_status).toBe('verified');
    expect(verified.dmarc_policy).toBe('quarantine');
    expect(verified.dns_records.every((record) => record.status === 'verified')).toBe(true);
    const events = await app.eventsOf('sender_identity.verification_changed');
    expect(events.map((event) => (event.data as Json)['new_status'])).toContain('verified');
  });

  it('AC-F19-52: a removed DKIM record degrades the identity, alerts staff and blocks marketing', async () => {
    const dkim = main.dns_records.find((record) => record.purpose === 'dkim');
    dns.remove(dkim?.host as string);
    now = new Date(now.getTime() + 25 * 60 * 60 * 1000);
    await verificationTick(deps());
    const degraded = ok<Identity>(await app.call(admin, 'GET', `/sender-identity/${main.id}`));
    expect(degraded.verification_status).toBe('degraded');
    expect(degraded.dns_records.find((record) => record.purpose === 'dkim')?.status).toBe('failed');
    expect(alerts.at(-1)).toMatchObject({
      type: 'staff.integration_error',
      senderIdentityId: main.id,
      status: 'degraded',
    });
    const mainUuid = decodePublicId('sid', main.id) as string;
    const marketing = await app.inEnvironment(() => resolveSender('email', 'marketing', mainUuid));
    expect(marketing).toEqual({ ok: false, reason: 'sender_unverified' });
    const transactional = await app.inEnvironment(() =>
      resolveSender('email', 'transactional', mainUuid),
    );
    expect(transactional.ok).toBe(true);

    // With a verified default identity, marketing falls back to it.
    publishAll(promo);
    ok(await app.call(admin, 'POST', `/sender-identity/${promo.id}/verify`));
    ok(await app.call(admin, 'PATCH', `/sender-identity/${promo.id}`, { is_default: true }));
    const fallback = await app.inEnvironment(() => resolveSender('email', 'marketing', mainUuid));
    expect(fallback.ok && fallback.fallback).toBe(true);
    expect(fallback.ok && fallback.identity.from_email).toBe('promo@deals.test');
  });

  it('fails after 72 h degraded and starts again from pending on request', async () => {
    now = new Date(now.getTime() + 73 * 60 * 60 * 1000);
    await verificationTick(deps());
    const failed = ok<Identity>(await app.call(admin, 'GET', `/sender-identity/${main.id}`));
    expect(failed.verification_status).toBe('failed');
    const retried = ok<Identity>(
      await app.call(admin, 'POST', `/sender-identity/${main.id}/verify`),
    );
    expect(retried.verification_status).toBe('pending');
    publishAll(main);
    const restored = ok<Identity>(
      await app.call(admin, 'POST', `/sender-identity/${main.id}/verify`),
    );
    expect(restored.verification_status).toBe('verified');
  });

  it('verifies SMS senders at once and needs the sender', async () => {
    const missing = await app.call(admin, 'POST', '/sender-identity', { channel: 'sms' });
    expect(errorOf(missing)).toMatchObject({ code: 'REQUIRED', field: 'sms_sender' });
    const sms = ok<Identity>(
      await app.call(admin, 'POST', '/sender-identity', {
        channel: 'sms',
        sms_sender: 'SHOPBA',
        sms_sender_type: 'alphanumeric',
        countries: ['BA'],
      }),
      201,
    );
    expect(sms).toMatchObject({ verification_status: 'verified', is_default: true });
    const list = ok<{ items: Identity[] }>(
      await app.call(reader, 'GET', '/sender-identity?channel=sms'),
    );
    expect(list.items).toHaveLength(1);
    ok(await app.call(admin, 'DELETE', `/sender-identity/${sms.id}`));
    const gone = await app.call(admin, 'GET', `/sender-identity/${sms.id}`);
    expect(gone.status).toBe(404);
  });
});
