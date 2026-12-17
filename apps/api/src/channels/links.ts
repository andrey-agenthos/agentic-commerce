import { renderUrlTemplate, type UrlTemplateKey } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';

// F05 §5.2.1 storefront links of a channel for other modules (F15 cart recovery): the channel's
// URL template of `key` (the store default merged with the channel's own) rendered with `values`.
// Null when the channel has no template for the key or the rendered URL is not valid.

export async function channelLink(
  channelId: string,
  key: UrlTemplateKey,
  values: Record<string, string>,
  options: { locale?: string | null; production: boolean },
): Promise<string | null> {
  const [row] = await db
    .select({
      slug: schema.channel.slug,
      baseUrl: schema.channel.storefront_base_url,
      templates: schema.channel.url_templates,
    })
    .from(schema.channel)
    .where(eq(schema.channel.id, channelId))
    .limit(1);
  if (!row) return null;
  const [store] = await db
    .select({
      storefrontUrl: schema.storeSettings.storefront_url,
      templates: schema.storeSettings.default_url_templates,
    })
    .from(schema.storeSettings)
    .limit(1);
  const own = row.templates as Record<string, unknown>;
  const fallback: Record<string, unknown> = store?.templates ?? {};
  const template = typeof own[key] === 'string' ? own[key] : fallback[key];
  if (typeof template !== 'string') return null;
  const rendered = renderUrlTemplate(
    key,
    template,
    {
      baseUrl: row.baseUrl ?? store?.storefrontUrl ?? null,
      channelSlug: row.slug,
      locale: options.locale ?? undefined,
      values,
    },
    { production: options.production },
  );
  return rendered.ok ? rendered.url : null;
}
