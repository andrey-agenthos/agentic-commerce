import {
  decodePublicId,
  encodePublicId,
  type pagePreviewToken,
  type pageRotatePreviewSecret,
} from '@commerce/contracts';
import { and, db, eq, isNull, schema } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { layoutError } from '../layouts/errors.js';
import { newPreviewSecret } from '../layouts/layout-store.js';
import {
  PREVIEW_TTL,
  readPreviewToken,
  signPreviewToken,
  verifyPreviewToken,
} from '../layouts/preview.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { channelUrls } from './entity-urls.js';
import { findPage, findPageType, pag, pagePath, ptp, slugChain, type PageRow } from './pages.js';
import type { ContentDependencies } from './ports.js';

// F21 §9.2 page previews (AC-F21-29): a signed token (the F27 construction, layouts/preview.ts)
// lets the storefront read a page that is not public yet. Rotating the page's secret revokes it.

const setSecret = (id: string, preview_secret: string) =>
  db.update(schema.page).set({ preview_secret }).where(eq(schema.page.id, id));

/**
 * The page a preview token opens in this channel, whatever its status (never one in the trash).
 * INVALID_PREVIEW_TOKEN when the token is malformed, expired, revoked or for another channel.
 */
export async function previewedPage(
  deps: ContentDependencies,
  environmentId: string,
  channelId: string,
  token: string,
): Promise<PageRow> {
  const invalid = (reason: string) =>
    layoutError('INVALID_PREVIEW_TOKEN', 'preview_token', { reason });
  const id = decodePublicId('pag', readPreviewToken(token).entityId);
  const [row] =
    id === undefined
      ? []
      : await db
          .select()
          .from(schema.page)
          .where(
            and(
              eq(schema.page.environment_id, environmentId),
              eq(schema.page.id, id),
              isNull(schema.page.deleted_at),
            ),
          )
          .limit(1);
  if (!row || row.preview_secret === null) throw invalid('page');
  const claims = verifyPreviewToken(
    token,
    deps.previewKeys.environmentKey(environmentId),
    row.preview_secret,
  );
  if (claims.channelId !== encodePublicId('chn', channelId)) throw invalid('channel');
  return row;
}

export function pagePreviewHandlers(deps: ContentDependencies, handlers: OperationHandlers) {
  const previewToken: OperationHandler<typeof pagePreviewToken> = async (input, context) => {
    const environment = environmentOf(context);
    const page = await findPage(environment.id, input.id, { lock: true, field: 'id' });
    const resolved = await resolveStorefrontChannel(context, {
      channel: input.channel_id,
      locale: input.locale,
    });
    // Without a locale the channel's default one, not the language of the dashboard's browser.
    const channel = {
      id: resolved.id,
      locale: input.locale === undefined ? resolved.defaultLocale : resolved.locale,
    };
    const secret = page.preview_secret ?? newPreviewSecret();
    if (page.preview_secret === null) await setSecret(page.id, secret);
    const expiresAt = Math.floor(Date.now() / 1000) + (input.ttl_s ?? PREVIEW_TTL.default);
    const expires_at = new Date(expiresAt * 1000).toISOString();
    const token = signPreviewToken(
      {
        entityId: pag(page.id),
        expiresAt,
        channelId: encodePublicId('chn', channel.id),
        locale: input.locale ?? null,
      },
      deps.previewKeys.environmentKey(environment.id),
      secret,
    );
    await audit(context, 'page.preview_token', page, { expires_at });
    return {
      token,
      preview_url: await previewUrl(context, page, channel, token),
      expires_at,
    };
  };

  /** The page's address in the channel with the token; null without one (§9.2). */
  async function previewUrl(
    context: OperationContext,
    page: PageRow,
    channel: { id: string; locale: string },
    token: string,
  ): Promise<string | null> {
    const type = await findPageType(environmentOf(context).id, ptp(page.page_type_id));
    const urls = await channelUrls(handlers, context, channel.id);
    const locale = channel.locale === urls.defaultLocale ? undefined : channel.locale;
    const path = pagePath(type, await slugChain(page, locale), locale);
    if (path === null || urls.baseUrl === null) return null;
    const url = new URL(`${urls.baseUrl}${urls.localize(path, channel.locale)}`);
    url.searchParams.set('preview_token', token);
    return url.toString();
  }

  const rotateSecret: OperationHandler<typeof pageRotatePreviewSecret> = async (input, context) => {
    const page = await findPage(environmentOf(context).id, input.id, { lock: true, field: 'id' });
    await setSecret(page.id, newPreviewSecret());
    await audit(context, 'page.rotate_preview_secret', page, { preview_secret: 'rotated' });
    return { id: pag(page.id), rotated: true };
  };

  const audit = (
    context: OperationContext,
    operation: string,
    page: PageRow,
    details: Record<string, unknown>,
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action: operation === 'page.preview_token' ? 'execute' : 'update',
      resource: { type: 'page', id: page.id, display: page.title },
      context: details,
    });

  return { previewToken, rotateSecret };
}
