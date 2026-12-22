import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TemplateProduct } from '../src/automations/liquid.js';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F19.9 message templates and Liquid rendering (§5.17–5.18, §8.12.1, §9.7): versions, lint,
 * publish rules (AC-F19-47), layouts and snippets, preview with sample data and real profiles,
 * test sends and HTML import. The provider is a fake F24 adapter: nothing is really sent.
 */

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

const recommended: TemplateProduct[] = [];

let app: CatalogApp;
let admin: string;
let reader: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Version = {
  version_number: number;
  status: string;
  version: number;
  lint: { errors: { code: string; field: string | null }[]; warnings: { code: string }[] };
  required_objects: string[];
  variables_used: string[];
};
type Detail = Json & {
  id: string;
  draft_version: Version | null;
  published_version: Version | null;
};

const FOOTER = '<p>{{ store.address }} <a href="{{ links.unsubscribe_url }}">Unsubscribe</a></p>';

async function create(body: Json): Promise<Detail> {
  return ok<Detail>(await app.call(admin, 'POST', '/template', body), 201);
}

async function save(id: string, contents: Json, defaultLocale = 'en'): Promise<Version> {
  return ok<Version>(
    await app.call(admin, 'POST', `/template/${id}/draft-save`, {
      default_locale: defaultLocale,
      contents,
    }),
  );
}

const publish = (id: string) => app.call(admin, 'POST', `/template/${id}/publish`, {});
const preview = (id: string, body: Json = {}, token = admin) =>
  app.call(token, 'POST', `/template/${id}/preview`, body);

beforeAll(async () => {
  const adapters = new AdapterRegistry();
  for (const key of ['amazon_ses', 'twilio_sms']) adapters.register(key, fake);
  app = await startCatalogApp({
    slug: 'message-templates',
    integrations: { adapters },
    automations: {
      trackingHost: 't.platform.test',
      now: () => new Date('2026-12-10T10:00:00Z'),
      recommendations: { forMessage: () => Promise.resolve(recommended) },
      staff: { isStaffEmail: (email) => Promise.resolve(email === 'staff@shop.test') },
    },
  });
  admin = await app.seedKey([
    'templates:read',
    'templates:write',
    'templates:delete',
    'customers:read',
    'customers:write',
    'messages:read',
    'messages:configure',
    'automations:read',
    'automations:write',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  reader = await app.seedKey(['templates:read']);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('templates and versions', () => {
  it('creates a template with draft version 1 and lints it', async () => {
    const created = await create({
      key: 'cart_reminder',
      name: 'Cart reminder',
      channel: 'email',
      contents: {
        en: {
          subject: "{{ customer.first_name | default: 'Hi' }}, you left something behind",
          body: { type: 'code', html: '<p>Your cart: {{ checkout.total | money }}</p>' },
        },
      },
    });
    expect(created).toMatchObject({
      key: 'cart_reminder',
      kind: 'message',
      category: 'marketing',
      editor: 'code',
      status: 'active',
      published: null,
      draft: { version_number: 1, status: 'draft', locales: ['en'] },
    });
    expect(created.id).toMatch(/^tpl_/);
    const draft = created.draft_version as Version;
    expect(draft.required_objects).toEqual(['checkout']);
    expect(draft.variables_used).toEqual(['checkout.total', 'customer.first_name']);
    expect(draft.lint.errors.map((e) => e.code).sort()).toEqual([
      'missing_address',
      'missing_unsubscribe',
    ]);
    const duplicate = await app.call(admin, 'POST', '/template', {
      key: 'cart_reminder',
      name: 'Again',
      channel: 'email',
    });
    expect(errorOf(duplicate)).toMatchObject({ code: 'UNIQUE', field: 'key' });
  });

  it('AC-F19-47: refuses to publish a marketing email without an unsubscribe link', async () => {
    const response = await publish('key:cart_reminder');
    expect(response.status).toBe(422);
    expect(errorOf(response)).toMatchObject({ code: 'TEMPLATE_MISSING_UNSUBSCRIBE' });
  });

  it('publishes once the footer is there; published versions are immutable', async () => {
    const saved = await save('key:cart_reminder', {
      en: {
        subject: 'Your cart is waiting',
        body: { type: 'code', html: `<p>{{ checkout.total | money }}</p>${FOOTER}` },
      },
    });
    expect(saved.lint.errors).toEqual([]);
    const published = ok<Version>(await publish('key:cart_reminder'));
    expect(published).toMatchObject({ version_number: 1, status: 'published' });
    const detail = ok<Detail>(await app.call(reader, 'GET', '/template/key:cart_reminder'));
    expect(detail.draft_version).toBeNull();
    expect(detail['published']).toMatchObject({ version_number: 1 });
    // Editing after publish starts version 2; version 1 keeps its contents.
    const next = await save('key:cart_reminder', {
      en: { subject: 'Changed', body: { type: 'code', html: FOOTER } },
    });
    expect(next.version_number).toBe(2);
    const versions = ok<{ items: Version[] }>(
      await app.call(reader, 'GET', '/template/key:cart_reminder/versions'),
    );
    expect(versions.items.map((v) => [v.version_number, v.status])).toEqual([
      [2, 'draft'],
      [1, 'published'],
    ]);
    const stale = await app.call(admin, 'POST', '/template/key:cart_reminder/draft-save', {
      default_locale: 'en',
      expected_version: next.version + 5,
      contents: { en: { subject: 'x', body: { type: 'code', html: FOOTER } } },
    });
    expect(stale.status).toBe(409);
  });

  it('saves a draft with a Liquid syntax error and refuses to publish it', async () => {
    await create({ key: 'broken', name: 'Broken', channel: 'email', category: 'transactional' });
    const saved = await save('key:broken', {
      en: { subject: 'Hi', body: { type: 'code', html: '<p>{% if %}</p>' } },
    });
    expect(saved.lint.errors).toEqual([
      expect.objectContaining({ code: 'liquid_syntax', field: 'body.html' }),
    ]);
    expect(errorOf(await publish('key:broken'))).toMatchObject({ code: 'TEMPLATE_LIQUID_SYNTAX' });
  });

  it('validates contents per channel', async () => {
    const response = await app.call(admin, 'POST', '/template', {
      key: 'bad_push',
      name: 'Bad push',
      channel: 'push',
      contents: { en: { title: 'x' } },
    });
    expect(errorOf(response)).toMatchObject({ code: 'INVALID', field: 'contents.en.body' });
    const visual = await app.call(admin, 'POST', '/template', {
      key: 'visual',
      name: 'Visual',
      channel: 'email',
      kind: 'layout',
      editor: 'visual',
    });
    expect(errorOf(visual)).toMatchObject({ code: 'INVALID', field: 'editor' });
  });

  it('keeps reads to templates:read', async () => {
    const denied = await app.call(reader, 'POST', '/template', {
      key: 'nope',
      name: 'Nope',
      channel: 'sms',
    });
    expect(denied.status).toBe(403);
    const list = ok<{ items: Json[] }>(await app.call(reader, 'GET', '/template?channel=email'));
    expect(list.items.map((item) => item['key'])).toEqual(
      expect.arrayContaining(['cart_reminder', 'broken']),
    );
  });
});

describe('layouts, snippets and preview', () => {
  it('wraps messages in a layout and renders snippets and sample data', async () => {
    await create({
      key: 'base_layout',
      name: 'Base layout',
      kind: 'layout',
      channel: 'email',
      contents: {
        en: {
          body: {
            type: 'code',
            html: `<html><body><main>{{ content }}</main>${FOOTER}</body></html>`,
          },
        },
      },
    });
    ok(await publish('key:base_layout'));
    await create({
      key: 'signature',
      name: 'Signature',
      kind: 'snippet',
      channel: 'email',
      contents: { en: { body: { type: 'code', html: '<p>– {{ store.name }}</p>' } } },
    });
    ok(await publish('key:signature'));
    const layout = ok<Detail>(await app.call(admin, 'GET', '/template/key:base_layout'));
    const created = await create({
      key: 'order_thanks',
      name: 'Order thanks',
      channel: 'email',
      layout_template_id: layout.id,
      contents: {
        en: {
          subject: 'Order {{ order.number }}',
          preheader: 'Thanks, {{ customer.first_name }}',
          body: {
            type: 'code',
            html: "<h1>{{ order.total | money }}</h1>{% for line in order.lines %}<p>{{ line.product_name }}</p>{% endfor %}{% snippet 'signature' %}",
          },
        },
      },
    });
    // The layout holds the unsubscribe link and the address: the message itself passes lint.
    expect((created.draft_version as Version).lint.errors).toEqual([]);
    const rendered = ok(await preview('key:order_thanks', { fixture_key: 'sample_order' }));
    expect(rendered).toMatchObject({
      locale: 'en',
      subject: 'Order 1001',
      preheader: 'Thanks, Ana',
    });
    const html = rendered['html'] as string;
    expect(html).toContain('<main><h1>');
    expect(html).toContain('<p>Linen shirt</p><p>Canvas tote</p>');
    expect(html).toContain('https://t.platform.test/u/preview');
    expect(html).toMatch(/105[.,]01/);
    expect(rendered['text']).toContain('Linen shirt');
    // A layout in use cannot be deleted.
    expect(errorOf(await app.call(admin, 'DELETE', `/template/${layout.id}`))).toMatchObject({
      code: 'TEMPLATE_IN_USE',
    });
  });

  it('picks the locale content and falls back to the language and the default', async () => {
    await create({
      key: 'multi',
      name: 'Multi',
      channel: 'sms',
      category: 'transactional',
      contents: { en: { body: 'Hello {{ customer.first_name }}' }, de: { body: 'Hallo' } },
    });
    expect(ok(await preview('key:multi', { locale: 'de-AT' }))['text']).toBe('Hallo');
    expect(ok(await preview('key:multi', { locale: 'fr' }))['text']).toBe('Hello Ana');
  });

  it('counts SMS segments and warns about a missing opt-out', async () => {
    const created = await create({
      key: 'sms_promo',
      name: 'SMS promo',
      channel: 'sms',
      contents: { en: { body: 'Sale today at {{ store.name }} ' + 'x'.repeat(170) } },
    });
    expect((created.draft_version as Version).lint.warnings.map((w) => w.code)).toContain(
      'sms_opt_out_missing',
    );
    const rendered = ok(await preview('key:sms_promo'));
    expect(rendered['sms_segments']).toMatchObject({ encoding: 'gsm7', segments: 2 });
    const ucs = await create({
      key: 'sms_unicode',
      name: 'Unicode',
      channel: 'sms',
      category: 'transactional',
      contents: { en: { body: 'Hvala što kupujete 🎉' } },
    });
    expect(ucs.id).toBeDefined();
    expect(ok(await preview('key:sms_unicode'))['sms_segments']).toMatchObject({
      encoding: 'ucs2',
      segments: 1,
    });
  });

  it('previews with a real customer only with customers:read', async () => {
    const customer = ok(
      await app.call(admin, 'POST', '/customer', {
        email: `marta.${String(Date.now())}@example.com`,
        first_name: 'Marta',
      }),
      201,
    );
    const customerId = customer['id'] as string;
    const rendered = ok(await preview('key:multi', { customer_id: customerId }));
    expect(rendered['text']).toBe('Hello Marta');
    const denied = await preview('key:multi', { customer_id: customerId }, reader);
    expect(errorOf(denied)).toMatchObject({ code: 'PERMISSION_DENIED', field: 'customer_id' });
  });

  it('fails the preview of an aborted render with TEMPLATE_RENDER_ERROR', async () => {
    await create({
      key: 'abort_me',
      name: 'Abort',
      channel: 'push',
      category: 'transactional',
      contents: {
        en: {
          title: '{% if product.in_stock %}{% abort_message "in_stock" %}{% endif %}Back',
          body: '{{ product.name }}',
        },
      },
    });
    const response = await preview('key:abort_me', { fixture_key: 'sample_product' });
    expect(response.status).toBe(422);
    expect(errorOf(response)).toMatchObject({
      code: 'TEMPLATE_RENDER_ERROR',
      details: { reason: 'aborted_by_template', abort_reason: 'in_stock' },
    });
    const rendered = ok(
      await preview('key:abort_me', {
        fixture_key: 'sample_product',
        trigger_payload: { product: { name: 'Linen shirt', in_stock: false } },
      }),
    );
    expect(rendered['content']).toMatchObject({ title: 'Back', body: 'Linen shirt' });
  });

  it('renders recommendations through the F11 port', async () => {
    recommended.splice(0, recommended.length, {
      id: 'prd_1',
      name: 'Tote',
      url: 'https://shop.test/p/tote',
    });
    await create({
      key: 'recs',
      name: 'Recs',
      channel: 'webhook',
      category: 'transactional',
      contents: {
        en: {
          method: 'POST',
          url: 'https://hooks.test/x',
          body: "{% recommendations placement:'cross_sell' for: order limit:3 %}{{ product.url }}{% empty %}none{% endrecommendations %}",
        },
      },
    });
    const rendered = ok(await preview('key:recs', { fixture_key: 'sample_order' }));
    expect((rendered['content'] as Json)['body']).toBe('https://shop.test/p/tote?rec=cross_sell');
  });
});

describe('test sends', () => {
  it('only sends to staff or allow-listed recipients, with a [TEST] subject', async () => {
    const denied = await app.call(admin, 'POST', '/template/key:cart_reminder/test-send', {
      recipients: ['stranger@example.com'],
    });
    expect(errorOf(denied)).toMatchObject({
      code: 'TEST_RECIPIENT_NOT_ALLOWED',
      field: 'recipients.0',
    });
    const connection = ok<{ id: string }>(
      await app.call(admin, 'POST', '/integration-connection', {
        name: 'SES',
        definition_key: 'amazon_ses',
        mode: 'live',
        credentials: {
          access_key_id: 'AKIAFAKE',
          secret_access_key: 'secretfake',
          region: 'eu-central-1',
        },
      }),
      201,
    );
    const config = ok<{ id: string }>(
      await app.call(admin, 'POST', '/messaging-channel-config', {
        channel: 'email',
        integration_connection_id: connection.id,
        name: 'SES',
      }),
      201,
    );
    const identity = ok<{ id: string }>(
      await app.call(admin, 'POST', '/sender-identity', {
        channel: 'email',
        from_email: 'hello@shop.test',
        from_name: 'Shop',
        channel_config_id: config.id,
        is_default: true,
      }),
      201,
    );
    const identityId = decodePublicId('sid', identity.id) as string;
    await app.inEnvironment(() =>
      db
        .update(schema.senderIdentity)
        .set({ verification_status: 'verified' })
        .where(sql`${schema.senderIdentity.id} = ${identityId}`),
    );
    ok(
      await app.call(admin, 'PATCH', '/automation-settings', {
        sandbox_allowlist: { emails: [], domains: ['qa.shop.test'], phones: [] },
      }),
    );
    const sent = ok<{ items: Json[] }>(
      await app.call(admin, 'POST', '/template/key:cart_reminder/test-send', {
        recipients: ['staff@shop.test', 'tester@qa.shop.test'],
        fixture_key: 'sample_checkout',
      }),
    );
    expect(sent.items).toEqual([
      expect.objectContaining({ recipient: 'staff@shop.test', status: 'sent' }),
      expect.objectContaining({ recipient: 'tester@qa.shop.test', status: 'sent' }),
    ]);
    expect(sends).toHaveLength(2);
    expect(sends[0]).toMatchObject({
      method: 'send_email',
      input: {
        from: { email: 'hello@shop.test', name: 'Shop' },
        to: [{ email: 'staff@shop.test' }],
        subject: '[TEST] Changed',
      },
    });
  });
});

describe('lifecycle', () => {
  it('duplicates, archives and deletes', async () => {
    const copy = ok<Detail>(
      await app.call(admin, 'POST', '/template/key:cart_reminder/duplicate', {
        key: 'cart_reminder_copy',
      }),
    );
    expect(copy).toMatchObject({ key: 'cart_reminder_copy', published: null, is_system: false });
    expect(copy.draft_version).toMatchObject({ version_number: 1 });
    const archived = ok<Detail>(await app.call(admin, 'POST', `/template/${copy.id}/archive`, {}));
    expect(archived['status']).toBe('archived');
    const active = ok<{ items: Json[] }>(await app.call(reader, 'GET', '/template'));
    expect(active.items.map((item) => item['key'])).not.toContain('cart_reminder_copy');
    const deleted = ok(await app.call(admin, 'DELETE', `/template/${copy.id}`));
    expect(deleted).toEqual({ id: copy.id, deleted: true });
    expect((await app.call(reader, 'GET', `/template/${copy.id}`)).status).toBe(404);
  });

  it('refuses to delete a system template', async () => {
    const created = await create({ key: 'sys', name: 'System', channel: 'sms' });
    const id = decodePublicId('tpl', created.id) as string;
    await app.inEnvironment(() =>
      db
        .update(schema.messageTemplate)
        .set({ is_system: true, system_key: 'order.confirmation' })
        .where(sql`${schema.messageTemplate.id} = ${id}`),
    );
    expect(errorOf(await app.call(admin, 'DELETE', `/template/${created.id}`))).toMatchObject({
      code: 'TEMPLATE_SYSTEM_PROTECTED',
    });
  });

  it('imports HTML without scripts, forms or handlers', async () => {
    const imported = ok<{ content: Json; lint: Version['lint'] }>(
      await app.call(admin, 'POST', '/template/render-html-import', {
        html: '<html><head><title>Hello</title><script>alert(1)</script></head><body onload="x()"><form action="/x"><input name="a"></form><img src="https://cdn.test/a.png"><a href="javascript:evil()">x</a></body></html>',
      }),
    );
    expect(imported.content['subject']).toBe('Hello');
    const html = (imported.content['body'] as Json)['html'] as string;
    expect(html).not.toMatch(/script|onload|<form|<input|javascript:/);
    expect(imported.lint.errors.map((e) => e.code)).toEqual(['missing_alt']);
  });
});

describe('visual emails (F19.10, §8.12.2)', () => {
  const footer = {
    id: 'f',
    type: 'footer',
    text: [],
    unsubscribe_label: 'Unsubscribe',
    preferences_label: 'Email settings',
  };
  const greeting = {
    id: 'a',
    type: 'text',
    text: [
      { type: 'text', value: 'Hi ' },
      { type: 'detail', detail: 'first_name', fallback: 'there' },
      { type: 'text', value: ', {{ not liquid }} <b>' },
    ],
  };
  const content = (blocks: unknown[], subject = 'Your cart') => ({
    subject,
    preheader: null,
    body: { type: 'visual', blocks },
    text: null,
  });
  const make = (key: string, category = 'marketing') =>
    create({ key, name: key, channel: 'email', category, editor: 'visual' });
  type Rendered = { html: string; text: string };

  it('AC-F19-88 writes the fallback for a customer without a first name', async () => {
    const template = await make('visual-greeting');
    const version = await save(template.id, { en: content([greeting, footer]) });
    expect(version.lint.errors).toEqual([]);
    const nameless = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer', { email: 'nameless@example.com' }),
      201,
    );
    const rendered = ok<Rendered>(await preview(template.id, { customer_id: nameless.id }));
    expect(rendered.text).toContain('Hi there,');
    expect(rendered.html).toContain(
      '{{ not liquid }}'.replaceAll('{', '&#123;').replaceAll('}', '&#125;'),
    );
    expect(rendered.html).not.toContain('<b>');
    expect(ok<Rendered>(await preview(template.id)).text).toContain('Hi Ana,');
  });

  it('AC-F19-97 puts the code into every cart link and shows its value and expiry', async () => {
    const template = await make('visual-cart');
    const blocks = [
      { id: 'c', type: 'cart_items', total_label: 'Total', button_label: 'Back to cart' },
      {
        id: 'd',
        type: 'discount_code',
        title: [{ type: 'text', value: 'For you' }],
        step_key: null,
        show_expiry: true,
        expiry_label: 'Valid until',
      },
      { id: 'b', type: 'button', label: 'Open cart', target: { kind: 'cart' } },
      footer,
    ];
    const version = await save(template.id, { en: content(blocks) });
    expect(version.lint.errors).toEqual([]);
    expect(version.required_objects).toEqual(expect.arrayContaining(['checkout', 'coupon']));
    const rendered = ok<Rendered>(await preview(template.id, { fixture_key: 'sample_checkout' }));
    const links = [...rendered.html.matchAll(/href="([^"]*checkout\/recover[^"]*)"/g)].map(
      (m) => m[1],
    );
    expect(links).toEqual([
      'https://shop.example.com/checkout/recover/sample-token?voucher=SAMPLE10',
      'https://shop.example.com/checkout/recover/sample-token?voucher=SAMPLE10',
    ]);
    expect(rendered.text).toContain('SAMPLE10');
    expect(rendered.text).toContain('10 %');
    expect(rendered.text).toContain('Valid until');
    expect(rendered.text).toContain('Linen shirt');
  });

  it('leaves the cart link alone in an email that shows no code', async () => {
    const template = await make('visual-no-code');
    await save(template.id, {
      en: content([
        { id: 'b', type: 'button', label: 'Open cart', target: { kind: 'cart' } },
        footer,
      ]),
    });
    const rendered = ok<Rendered>(await preview(template.id, { fixture_key: 'sample_checkout' }));
    expect(rendered.html).toContain('checkout/recover/sample-token"');
    expect(rendered.html).not.toContain('voucher=');
  });

  it('keeps marketing emails unpublishable without the footer', async () => {
    const template = await make('visual-no-footer');
    const version = await save(template.id, { en: content([greeting]) });
    expect(version.lint.errors.map((e) => e.code).sort()).toEqual([
      'missing_address',
      'missing_unsubscribe',
    ]);
    expect((await publish(template.id)).status).toBe(422);
  });

  it('keeps the body type in step with the editor', async () => {
    const template = await make('visual-mismatch');
    const result = await app.call(admin, 'POST', `/template/${template.id}/draft-save`, {
      default_locale: 'en',
      contents: { en: { subject: 'x', body: { type: 'code', html: '' } } },
    });
    expect(errorOf(result)?.code).toBe('INVALID');
  });
});
