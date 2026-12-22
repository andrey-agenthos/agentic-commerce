import { newRequestId } from '@commerce/contracts';
import { db, eq, runInScope, schema } from '@commerce/db';
import type { MessageDescriptor } from '@commerce/messages';
import { Controller, Get, Inject, Optional, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { OperationHandlers, type OperationContext } from '../gateway/handlers.js';
import type { EnvironmentResolver } from '../gateway/ports.js';
import { ENVIRONMENT_RESOLVER } from '../gateway/tokens.js';
import { SERVER_MESSAGES } from '../i18n/i18n.module.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import {
  confirmConsent,
  preferencesOf,
  unsubscribe,
  updatePreferences,
  type ConsentActor,
} from './consent.js';
import { CONSENT_PAGE } from './consent-pages.js';
import {
  PREFERENCE_TOKEN_TTL_S,
  signConsentToken,
  tokenEnvironment,
  verifyConsentToken,
  type ConsentTokenPayload,
  type TokenKind,
} from './consent-tokens.js';
import { recordClick, recordOpen, recordUnsubscribe } from './delivery.js';
import {
  verifyMessageToken,
  type MessageTokenKind,
  type MessageTokenPayload,
} from './message-tokens.js';
import type { AutomationDependencies } from './ports.js';
import { ensureSettings } from './store.js';
import { AUTOMATION_DEPENDENCIES } from './tokens.js';

// F19 §9.11 consent endpoints of the tracking host (slice F19.8): the one-click unsubscribe of
// RFC 8058 (`POST /u/{token}`), the unsubscribe page (`GET /u/{token}`), the double opt-in
// confirmation (`GET /confirm/{token}`) and the hosted preference center
// (`GET /preferences/{token}`). Not operations: mail clients and shoppers call them without any
// credential, the signed token is the authorisation and names the environment (like the media
// host and the PSP webhooks, 04 §8 rule 1 exceptions). Headless stores use the storefront
// operations (`consent.unsubscribe`, `consent.confirm`, `preferences.*`).

// A wildcard, not a `:token` parameter: tokens are longer than the router's parameter limit.
const TOKEN = '*';
const TOKEN_SHAPE = /^[A-Za-z0-9._-]{20,1024}$/;
const tokenOf = (request: FastifyRequest) => (request.params as { '*'?: string })['*'] ?? '';

type Branding = { accent: string; logoUrl: string | null };
type Html = { status: number; title: string; body: string; branding?: Branding };

type PreferenceCenter = {
  mode: string;
  headless_url: string | null;
  show_global_unsubscribe: boolean;
  logo_asset_id: string | null;
  accent_color: string;
};

const PAGE_CHANNELS = ['email', 'sms', 'whatsapp', 'viber'] as const;

/** One change posted by a button of the hosted page; anything else is not a change. */
function changeOf(body: unknown) {
  const { channel, topic, status } = (body ?? {}) as Record<string, unknown>;
  const known = PAGE_CHANNELS.find((item) => item === channel);
  if (!known || typeof topic !== 'string' || !/^[a-z0-9_]{1,64}$/.test(topic)) return null;
  if (status !== 'subscribed' && status !== 'unsubscribed') return null;
  return { channel: known, topic_key: topic, status } as const;
}

/** A transparent 1×1 GIF. */
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

@Controller()
export class TrackingHostController {
  constructor(
    @Inject(AUTOMATION_DEPENDENCIES) private readonly deps: AutomationDependencies,
    @Inject(ENVIRONMENT_RESOLVER) private readonly environments: EnvironmentResolver,
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Optional() @Inject(SERVER_MESSAGES) private readonly messages?: ServerMessages,
  ) {}

  /** RFC 8058 one-click: unsubscribes and answers 200 with no page, cookies or confirmation. */
  @Post(`/u/${TOKEN}`)
  async oneClick(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const done = await this.#inScope(request, 'u', async (payload, actor) => {
      await unsubscribe(this.deps, payload.e, actor, payload, { source: 'list_unsubscribe' });
      if (payload.m) await recordUnsubscribe(this.deps, payload.m, actor);
      return true;
    });
    void reply
      .status(done ? 200 : 404)
      .header('Cache-Control', 'no-store')
      .type('text/plain');
    await reply.send('');
  }

  @Get(`/u/${TOKEN}`)
  async unsubscribePage(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const language = await this.#language(request);
    const result = await this.#inScope(request, 'u', async (payload, actor) => {
      const [done] = await unsubscribe(this.deps, payload.e, actor, payload, {
        source: 'unsubscribe_link',
      });
      if (payload.m) await recordUnsubscribe(this.deps, payload.m, actor);
      const settings = await ensureSettings(payload.e);
      const prefToken = this.#preferenceToken(payload);
      const center = settings.preference_center as { mode: string; headless_url: string | null };
      if (center.mode === 'headless' && center.headless_url) {
        const url = new URL(center.headless_url);
        url.searchParams.set('token', prefToken);
        if (done?.topic_key) url.searchParams.set('unsubscribed', done.topic_key);
        return { redirect: url.toString() };
      }
      const topicName = done?.topic_key
        ? (await preferencesOf(this.deps, payload.e, await this.#customer(payload))).channels[
            done.channel
          ]?.topics.find((t) => t.key === done.topic_key)?.name
        : undefined;
      return {
        page: {
          status: 200,
          title: await this.#t(CONSENT_PAGE.unsubscribedTitle, language),
          body: `<p>${escape(
            topicName
              ? await this.#t(CONSENT_PAGE.unsubscribedTopic, language, { topic: topicName })
              : await this.#t(CONSENT_PAGE.unsubscribedAll, language),
          )}</p><p><a href="/preferences/${prefToken}">${escape(
            await this.#t(CONSENT_PAGE.managePreferences, language),
          )}</a></p>`,
        },
      };
    });
    await this.#answer(reply, result, language);
  }

  @Get(`/confirm/${TOKEN}`)
  async confirmPage(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const language = await this.#language(request);
    const result = await this.#inScope(request, 'c', async (payload, actor) => {
      await confirmConsent(this.deps, payload.e, actor, payload);
      return {
        page: {
          status: 200,
          title: await this.#t(CONSENT_PAGE.confirmedTitle, language),
          body: `<p>${escape(await this.#t(CONSENT_PAGE.confirmedBody, language))}</p>`,
        },
      };
    });
    await this.#answer(reply, result, language);
  }

  @Get(`/preferences/${TOKEN}`)
  async preferencesPage(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const language = await this.#language(request);
    const token = tokenOf(request);
    const saved = (request.query as { saved?: string }).saved === '1';
    const result = await this.#inScope(request, 'p', async (payload) => {
      const settings = await ensureSettings(payload.e);
      const center = settings.preference_center as PreferenceCenter;
      if (center.mode === 'headless' && center.headless_url) {
        const url = new URL(center.headless_url);
        url.searchParams.set('token', token);
        return { redirect: url.toString() };
      }
      return {
        page: {
          status: 200,
          title: await this.#t(CONSENT_PAGE.preferencesTitle, language),
          body:
            (saved
              ? `<p role="status">${escape(await this.#t(CONSENT_PAGE.saved, language))}</p>`
              : '') + (await this.#preferenceSections(payload, center, language)),
          branding: {
            accent: center.accent_color,
            logoUrl: await this.#logoUrl(center.logo_asset_id),
          },
        },
      };
    });
    await this.#answer(reply, result, language);
  }

  /** A button of the hosted page: one change, then the page again (303, so reload is safe). */
  @Post(`/preferences/${TOKEN}`)
  async changePreference(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const language = await this.#language(request);
    const token = tokenOf(request).split('?')[0] as string;
    const change = changeOf(request.body);
    const result = await this.#inScope(request, 'p', async (payload, actor) => {
      if (!change) return null;
      await updatePreferences(this.deps, payload.e, actor, await this.#customer(payload), [change]);
      return { redirect: `/preferences/${token}?saved=1`, status: 303 };
    });
    await this.#answer(reply, result, language);
  }

  /** One section per channel the shopper has an address for, a button per type of message. */
  async #preferenceSections(
    payload: ConsentTokenPayload,
    center: PreferenceCenter,
    language: string,
  ): Promise<string> {
    const preferences = await preferencesOf(this.deps, payload.e, await this.#customer(payload));
    const headings = {
      email: CONSENT_PAGE.channelEmail,
      sms: CONSENT_PAGE.channelSms,
      whatsapp: CONSENT_PAGE.channelWhatsapp,
      viber: CONSENT_PAGE.channelViber,
    } as const;
    const statusText = {
      subscribed: await this.#t(CONSENT_PAGE.statusSubscribed, language),
      pending_confirmation: await this.#t(CONSENT_PAGE.statusPending, language),
      unsubscribed: await this.#t(CONSENT_PAGE.statusNotSubscribed, language),
      not_set: await this.#t(CONSENT_PAGE.statusNotSubscribed, language),
    };
    const buttonText = {
      subscribed: await this.#t(CONSENT_PAGE.subscribeTopic, language),
      unsubscribed: await this.#t(CONSENT_PAGE.unsubscribeTopic, language),
    };
    const sections: string[] = [];
    for (const channel of PAGE_CHANNELS) {
      const entry = preferences.channels[channel];
      if (!entry) continue;
      const rows = entry.topics
        .map((topic) => {
          const next =
            topic.status === 'subscribed' || topic.status === 'pending_confirmation'
              ? 'unsubscribed'
              : 'subscribed';
          const id = `${channel}-${topic.key}`;
          return (
            `<li><div id="${escape(id)}"><strong>${escape(topic.name)}</strong> ` +
            `<span>${escape(statusText[topic.status])}</span>${
              topic.description ? `<br><small>${escape(topic.description)}</small>` : ''
            }</div><form method="post">` +
            `<input type="hidden" name="channel" value="${channel}">` +
            `<input type="hidden" name="topic" value="${escape(topic.key)}">` +
            `<button name="status" value="${next}" aria-describedby="${escape(id)}">${escape(
              buttonText[next],
            )}</button></form></li>`
          );
        })
        .join('');
      const unsubscribeAll = center.show_global_unsubscribe
        ? `<p><a href="/u/${signConsentToken(this.deps.messagingTokenKey, {
            k: 'u',
            e: payload.e,
            c: payload.c,
            ch: channel,
          })}">${escape(await this.#t(CONSENT_PAGE.unsubscribeAll, language))}</a></p>`
        : '';
      sections.push(
        `<h2>${escape(await this.#t(headings[channel], language))} <small>${escape(
          entry.address_masked,
        )}</small></h2><ul>${rows}</ul>${unsubscribeAll}`,
      );
    }
    return sections.join('');
  }

  /** The delivery URL of the store's logo (F09 `asset.transform_url`), or none. */
  async #logoUrl(assetId: string | null): Promise<string | null> {
    const handler = this.handlers.get('asset.transform_url');
    if (!assetId || !handler) return null;
    try {
      // The operation reads only its input and the current scope.
      const built = await handler({ id: assetId, transform: 'w_480' }, {} as OperationContext);
      return (built as { url: string }).url;
    } catch {
      return null;
    }
  }

  /** §8.12.3 open pixel: always the 1×1 GIF, the open is recorded when the token is valid. */
  @Get(`/o/${TOKEN}`)
  async openPixel(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const token = tokenOf(request).replace(/\.gif$/, '');
    await this.#inMessageScope(token, 'o', async (_payload, row) => {
      await recordOpen(this.deps, row, {
        at: this.deps.now(),
        userAgent: request.headers['user-agent'] ?? null,
        ip: request.ip,
      });
    });
    void reply
      .status(200)
      .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
      .type('image/gif');
    await reply.send(PIXEL);
  }

  /** §8.12.4 click redirect: records the click (bot detection BR-F19-87) and redirects. */
  @Get(`/c/${TOKEN}`)
  async click(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const target = await this.#inMessageScope(tokenOf(request), 'c', async (payload, row) => {
      const link = row.tracked_links.find((item) => item.i === payload.index);
      if (!link) return null;
      await recordClick(this.deps, row, {
        at: this.deps.now(),
        index: link.i,
        url: link.url,
        userAgent: request.headers['user-agent'] ?? null,
        ip: request.ip,
      });
      return link.url;
    });
    void reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
    if (target) {
      await reply.redirect(target, 302);
      return;
    }
    const language = await this.#language(request);
    await this.#answer(reply, null, language);
  }

  /** §9.11 view in browser: the stored body while it is retained, else 404. */
  @Get(`/v/${TOKEN}`)
  async viewInBrowser(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const html = await this.#inMessageScope(tokenOf(request), 'v', async (_payload, row) => {
      const [content] = await db
        .select()
        .from(schema.messageContent)
        .where(eq(schema.messageContent.message_id, row.id))
        .limit(1);
      return content?.html ?? null;
    });
    if (!html) {
      const language = await this.#language(request);
      await this.#answer(reply, null, language);
      return;
    }
    void reply
      .status(200)
      .header('Cache-Control', 'no-store')
      .header('X-Robots-Tag', 'noindex')
      .header(
        'Content-Security-Policy',
        "default-src 'none'; img-src * data:; style-src 'unsafe-inline'",
      )
      .type('text/html; charset=utf-8');
    await reply.send(html);
  }

  /** Verifies a message token and runs `work` with its message in its environment. */
  async #inMessageScope<T>(
    token: string,
    kind: MessageTokenKind,
    work: (payload: MessageTokenPayload, row: schema.MessageRow) => Promise<T>,
  ): Promise<T | null> {
    const payload = verifyMessageToken(this.deps.messagingTokenKey, token, kind);
    if (!payload) return null;
    const environment = await this.environments.byId(payload.environmentId);
    if (!environment || environment.status !== 'active') return null;
    return runInScope(
      {
        kind: 'environment',
        organizationId: environment.organizationId,
        environmentId: environment.id,
      },
      async () => {
        const [row] = await db
          .select()
          .from(schema.message)
          .where(eq(schema.message.id, payload.messageId))
          .limit(1);
        return row ? work(payload, row) : null;
      },
    );
  }

  /** Verifies the token and runs `work` in its environment; null for an invalid token. */
  async #inScope<T>(
    request: FastifyRequest,
    kind: TokenKind,
    work: (payload: ConsentTokenPayload, actor: ConsentActor) => Promise<T>,
  ): Promise<T | null> {
    const token = tokenOf(request);
    if (!TOKEN_SHAPE.test(token)) return null;
    const environmentId = tokenEnvironment(token);
    if (!environmentId) return null;
    const payload = verifyConsentToken(this.deps.messagingTokenKey, token, kind, this.deps.now());
    if (!payload) return null;
    const environment = await this.environments.byId(environmentId);
    if (!environment || environment.status !== 'active') return null;
    const actor: ConsentActor = {
      requestId: newRequestId(),
      principal: { actor: { type: 'customer', id: payload.c } },
      ip: request.ip,
      userAgent: request.headers['user-agent'] ?? null,
    };
    return runInScope(
      { kind: 'environment', organizationId: environment.organizationId, environmentId },
      () => work(payload, actor),
    );
  }

  async #customer(payload: ConsentTokenPayload) {
    const customer = await this.deps.customers.byId(payload.e, payload.c);
    if (!customer) throw new Error('The customer of the token no longer exists.');
    return customer;
  }

  #preferenceToken(payload: ConsentTokenPayload): string {
    return signConsentToken(this.deps.messagingTokenKey, {
      k: 'p',
      e: payload.e,
      c: payload.c,
      ch: payload.ch,
      x: Math.floor(this.deps.now().getTime() / 1000) + PREFERENCE_TOKEN_TTL_S,
    });
  }

  async #language(request: FastifyRequest): Promise<string> {
    if (!this.messages) return 'en';
    return this.messages.negotiate(request.headers['accept-language']);
  }

  async #t(
    message: MessageDescriptor,
    language: string,
    params?: Record<string, string>,
  ): Promise<string> {
    const fallback = params
      ? message.source.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')
      : message.source;
    if (!this.messages) return fallback;
    return this.messages.renderPlain(message.key, params, { language }, fallback);
  }

  async #answer(
    reply: FastifyReply,
    result: { redirect: string; status?: number } | { page: Html } | null,
    language: string,
  ): Promise<void> {
    void reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');
    if (result && 'redirect' in result) {
      await reply.redirect(result.redirect, result.status ?? 302);
      return;
    }
    const page: Html = result?.page ?? {
      status: 404,
      title: await this.#t(CONSENT_PAGE.invalidTitle, language),
      body: `<p>${escape(await this.#t(CONSENT_PAGE.invalidBody, language))}</p>`,
    };
    const logo = page.branding?.logoUrl ?? null;
    // Only a colour in the stored form reaches the style sheet.
    const accent = /^#[0-9A-Fa-f]{6}$/.test(page.branding?.accent ?? '')
      ? (page.branding?.accent as string)
      : '#111111';
    void reply
      .status(page.status)
      .header(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src https: http:; form-action 'self'",
      )
      .type('text/html; charset=utf-8');
    await reply.send(
      `<!doctype html><html lang="${escape(language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(
        page.title,
      )}</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5;border-top:4px solid ${accent};padding-top:1.5rem}img{max-width:12rem;max-height:4rem}a{color:${accent}}ul{list-style:none;padding:0}li{display:flex;gap:1rem;align-items:center;justify-content:space-between;padding:.75rem 0;border-bottom:1px solid #ddd}button{font:inherit;min-height:2.75rem;padding:0 1rem;border:1px solid ${accent};border-radius:.375rem;background:#fff;color:${accent};cursor:pointer}</style></head><body>${
        logo ? `<img src="${escape(logo)}" alt="">` : ''
      }<h1>${escape(page.title)}</h1>${page.body}</body></html>`,
    );
  }
}
