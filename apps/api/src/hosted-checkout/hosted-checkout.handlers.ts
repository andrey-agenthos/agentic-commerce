import {
  assertExpectedVersion,
  apiKeyCreate,
  channelGet,
  channelList,
  channelPaymentMethodList,
  checkoutGet,
  checkoutError,
  customerError,
  decodePublicId,
  encodePublicId,
  environmentLocaleList,
  hostedCheckoutError,
  shippingMethodList,
  storeSettingsGet,
  storefrontCheckoutGet,
  variantGet,
  variantList,
  PERMALINK_BUTTON_LABEL,
  type HostedCheckoutSettings,
  type Operation,
  type hostedCheckoutChannelSettingsList,
  type hostedCheckoutChannelSettingsUpdate,
  type hostedCheckoutConfigGet,
  type hostedCheckoutDisable,
  type hostedCheckoutEnable,
  type hostedCheckoutHandoffRedeem,
  type hostedCheckoutPermalinkBuild,
  type hostedCheckoutReadiness,
  type hostedCheckoutSettingsGet,
  type hostedCheckoutSettingsTranslationUpdate,
  type hostedCheckoutSettingsUpdate,
  type hostedCheckoutUrlCreate,
  type hostedCheckoutUrlCreateAdmin,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import {
  HANDOFF_TTL_MS,
  handoffKey,
  newJti,
  signHandoff,
  verifyHandoff,
  type HandoffClaims,
} from './handoff.js';
import type { HostedCheckoutDependencies } from './ports.js';
import {
  channelSettingsRow,
  checkoutBase,
  originOf,
  presentChannelSettings,
  settingsRow,
  type SettingsRow,
} from './settings.js';
import { contrastProblems, resolveColors, type ColorKey } from './theme.js';

// F30 §9 (slices F30.1, F30.2, F30.4 server side; MVP part). Other modules are read through
// their operations (03 C-27): store branding and legal settings (F05), channels (F05), payment
// methods (F16), delivery methods (F17), the checkout (F15), the managed key (F04).

async function invoke<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  input: z.input<O['input']>,
  context: OperationContext,
): Promise<z.output<O['output']>> {
  const handler = handlers.get(operation.name);
  if (!handler) throw new Error(`${operation.name} has no handler`);
  const value = await handler(operation.input.parse(input), {
    ...context,
    operation: operation.name,
    response: { append: () => undefined },
  });
  return operation.output.parse(value) as z.output<O['output']>;
}

type Store = z.output<typeof storeSettingsGet.output> | null;

const SETTINGS_FIELDS = [
  'logo_asset_id',
  'logo_height_px',
  'icon_asset_id',
  'colors',
  'font',
  'corner_style',
  'header_alignment',
  'notice',
  'summary_on_mobile',
  'show_express_checkout',
  'cart_permalinks_enabled',
  'permalink_max_lines',
  'order_page_enabled',
  'order_page_ttl_days',
] as const;
const CHANNEL_FIELDS = [
  'enabled',
  'store_url',
  'cart_url',
  'confirmation_mode',
  'success_url_template',
  'allowed_return_origins',
  'recovery_target',
] as const;

export function hostedCheckoutHandlers(
  deps: HostedCheckoutDependencies,
  handlers: OperationHandlers,
) {
  async function store(context: OperationContext): Promise<Store> {
    try {
      return await invoke(handlers, storeSettingsGet, {}, context);
    } catch {
      return null;
    }
  }

  function theme(row: SettingsRow, brand: Store) {
    const { colors, warnings } = resolveColors(row.colors, brand?.brand_colors ?? {});
    return {
      theme: {
        colors,
        font: row.font,
        corner_style: row.corner_style,
        header_alignment: row.header_alignment,
        logo_asset_id: row.logo_asset_id
          ? encodePublicId('ast', row.logo_asset_id)
          : (brand?.logo_asset_id ?? null),
        logo_height_px: row.logo_height_px,
        icon_asset_id: row.icon_asset_id
          ? encodePublicId('ast', row.icon_asset_id)
          : (brand?.icon_asset_id ?? null),
      },
      warnings,
    };
  }

  async function channels(context: OperationContext) {
    const out: { id: string; slug: string; status: string }[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await invoke(
        handlers,
        channelList,
        { first: 100, ...(after ? { after } : {}) },
        context,
      );
      for (const item of page.items)
        out.push({ id: item.id, slug: item.slug, status: item.status });
      if (!page.page_info.has_next_page || page.page_info.end_cursor === null) break;
      after = page.page_info.end_cursor;
    }
    return out;
  }

  /** §5.2 rows of the environment, by locale. */
  async function translations(environmentId: string) {
    const rows = await db
      .select({
        locale: schema.hostedCheckoutSettingsTranslation.locale,
        notice: schema.hostedCheckoutSettingsTranslation.notice,
      })
      .from(schema.hostedCheckoutSettingsTranslation)
      .where(eq(schema.hostedCheckoutSettingsTranslation.environment_id, environmentId))
      .orderBy(schema.hostedCheckoutSettingsTranslation.locale);
    return rows;
  }

  /** §8.9: the notice of the locale, else of its language, else the base notice. */
  async function noticeFor(environmentId: string, base: string | null, locale?: string) {
    if (!locale) return base;
    const rows = await translations(environmentId);
    const wanted = locale.toLowerCase();
    const language = wanted.split('-')[0];
    const exact = rows.find((row) => row.locale.toLowerCase() === wanted);
    const near = rows.find((row) => row.locale.toLowerCase().split('-')[0] === language);
    return (exact ?? near)?.notice ?? base;
  }

  async function present(
    context: OperationContext,
    row: SettingsRow,
  ): Promise<HostedCheckoutSettings> {
    const environment = environmentOf(context);
    const brand = await store(context);
    const { theme: resolved, warnings } = theme(row, brand);
    const host = checkoutBase(deps.platformUrl, environment.id);
    const items = [];
    for (const channel of await channels(context)) {
      const raw = decodePublicId('chn', channel.id) as string;
      items.push(
        presentChannelSettings(await channelSettingsRow(environment.id, raw), channel.slug, host),
      );
    }
    return {
      status: row.status,
      publishable_key_id:
        row.publishable_key_id === null ? null : encodePublicId('key', row.publishable_key_id),
      enabled_at: row.enabled_at ? new Date(row.enabled_at).toISOString() : null,
      logo_asset_id: row.logo_asset_id ? encodePublicId('ast', row.logo_asset_id) : null,
      logo_height_px: row.logo_height_px,
      icon_asset_id: row.icon_asset_id ? encodePublicId('ast', row.icon_asset_id) : null,
      colors: row.colors,
      font: row.font,
      corner_style: row.corner_style,
      header_alignment: row.header_alignment,
      notice: row.notice,
      summary_on_mobile: row.summary_on_mobile,
      show_express_checkout: row.show_express_checkout,
      cart_permalinks_enabled: row.cart_permalinks_enabled,
      permalink_max_lines: row.permalink_max_lines,
      order_page_enabled: row.order_page_enabled,
      order_page_ttl_days: row.order_page_ttl_days,
      translations: await translations(environment.id),
      theme: resolved,
      warnings,
      channels: items,
      version: row.version,
      updated_at: new Date(row.updated_at).toISOString(),
    };
  }

  const actor = (context: OperationContext) => ({
    updated_by_type: context.principal.actor.type,
    updated_by_id: context.principal.actor.id,
  });

  /** §8.11, blocking and warning checks this MVP can verify through owner operations. */
  async function readiness(context: OperationContext) {
    const brand = await store(context);
    const environment = environmentOf(context);
    const served = [];
    for (const channel of await channels(context)) {
      if (channel.status !== 'active') continue;
      const raw = decodePublicId('chn', channel.id) as string;
      if ((await channelSettingsRow(environment.id, raw)).enabled) served.push(channel);
    }
    const payment = [];
    for (const channel of served) {
      const methods = await invoke(
        handlers,
        channelPaymentMethodList,
        { channel_id: channel.id },
        context,
      );
      if (!methods.items.some((m) => m.is_enabled)) payment.push(channel.slug);
    }
    const delivery = await invoke(handlers, shippingMethodList, { first: 1 }, context);
    const links = brand?.legal_links;
    const checks = [
      {
        key: 'store_legal_name',
        severity: 'blocking' as const,
        passed: Boolean(brand?.legal_name),
        detail: null,
      },
      {
        key: 'legal_links',
        severity: 'blocking' as const,
        passed: Boolean(links?.['terms'] && links['privacy']),
        detail: null,
      },
      {
        key: 'channels',
        severity: 'blocking' as const,
        passed: served.length > 0,
        detail: null,
      },
      {
        key: 'payment',
        severity: 'blocking' as const,
        passed: payment.length === 0,
        detail: payment.length === 0 ? null : payment.join(', '),
      },
      {
        key: 'delivery',
        severity: 'blocking' as const,
        passed: delivery.items.length > 0,
        detail: null,
      },
      {
        key: 'support_contact',
        severity: 'warning' as const,
        passed: Boolean(brand?.support_email),
        detail: null,
      },
      {
        key: 'logo',
        severity: 'warning' as const,
        passed: Boolean(brand?.logo_asset_id),
        detail: null,
      },
    ];
    return { ready: checks.every((c) => c.passed || c.severity === 'warning'), checks };
  }

  /** The origins `return_to` and the success URL may use (BR-F30-23, §5.3). */
  async function allowedOrigins(
    context: OperationContext,
    channelId: string,
    row: Awaited<ReturnType<typeof channelSettingsRow>>,
  ): Promise<Set<string>> {
    const channel = await invoke(handlers, channelGet, { id: channelId }, context);
    const origins = new Set<string>();
    for (const url of [
      row.store_url,
      row.cart_url,
      channel.storefront_base_url,
      ...channel.allowed_origins,
      ...row.allowed_return_origins,
    ]) {
      const origin = originOf(url);
      if (origin) origins.add(origin);
    }
    return origins;
  }

  const enabledFor = async (environmentId: string, channelId: string) => {
    const settings = await settingsRow(environmentId);
    const channel = await channelSettingsRow(environmentId, channelId);
    if (settings.status !== 'enabled' || !channel.enabled) {
      throw hostedCheckoutError('HOSTED_CHECKOUT_DISABLED');
    }
    return { settings, channel };
  };

  /** §8.2 for both the storefront and the support link: checks, signed token, URL. */
  async function handoffUrl(
    context: OperationContext,
    checkout: {
      id: string;
      status: string;
      locale: string | null;
      channel: { id: string };
      lines: readonly unknown[];
    },
    input: {
      return_to?: string | undefined;
      locale?: string | undefined;
      visitor_id?: string | undefined;
      session_id?: string | undefined;
      consent?: string | undefined;
      customerId: string | null;
    },
  ) {
    const environment = environmentOf(context);
    const channelId = decodePublicId('chn', checkout.channel.id) as string;
    const { channel: own } = await enabledFor(environment.id, channelId);
    if (checkout.status === 'completed' || checkout.status === 'completing') {
      throw hostedCheckoutError('CHECKOUT_ALREADY_COMPLETED');
    }
    if (checkout.status === 'expired') {
      throw checkoutError('CHECKOUT_EXPIRED', 'checkout_id');
    }
    if (checkout.lines.length === 0) throw hostedCheckoutError('CHECKOUT_EMPTY');
    if (input.return_to !== undefined) {
      const origin = originOf(input.return_to);
      const allowed = await allowedOrigins(context, checkout.channel.id, own);
      if (!origin || !allowed.has(origin)) {
        throw hostedCheckoutError('RETURN_URL_NOT_ALLOWED', 'return_to');
      }
    }
    const now = deps.now();
    const claims: HandoffClaims = {
      v: 1,
      env: environment.id,
      ch: channelId,
      c: checkout.id,
      cu: input.customerId,
      vid: input.visitor_id ?? null,
      sid: input.session_id ?? null,
      cn: input.consent ?? null,
      rt: input.return_to ?? null,
      lc: input.locale ?? checkout.locale,
      jti: newJti(),
      iat: Math.floor(now.getTime() / 1000),
      exp: Math.floor((now.getTime() + HANDOFF_TTL_MS) / 1000),
    };
    const token = signHandoff(handoffKey(deps.secret, environment.id), claims);
    return {
      url: `${checkoutBase(deps.platformUrl, environment.id)}/c/${checkout.id}#h=${token}`,
      expires_at: new Date(claims.exp * 1000).toISOString(),
    };
  }

  return {
    settingsGet: (async (_input, context) =>
      present(context, await settingsRow(environmentOf(context).id))) satisfies OperationHandler<
      typeof hostedCheckoutSettingsGet
    >,

    settingsUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await settingsRow(environment.id);
      assertExpectedVersion(before.version, input.expected_version);
      const patch: Partial<SettingsRow> = {};
      for (const field of SETTINGS_FIELDS) {
        const value = input[field];
        if (value === undefined) continue;
        if (field === 'logo_asset_id' || field === 'icon_asset_id') {
          const raw = value === null ? null : decodePublicId('ast', value as string);
          if (raw === undefined) throw invalid(field, 'ASSET_INVALID');
          patch[field] = raw;
        } else {
          (patch as Record<string, unknown>)[field] = value;
        }
      }
      if (input.colors !== undefined) {
        // Explicit colors must pass §8.8 among themselves and over the inherited rest.
        const brand = await store(context);
        const { colors } = resolveColors(input.colors, brand?.brand_colors ?? {});
        const explicit = new Set(Object.keys(input.colors) as ColorKey[]);
        // Before any neutral fallback: the explicit values themselves are what is checked.
        const problems = contrastProblems({ ...colors, ...input.colors }, explicit);
        if (problems.length > 0) {
          throw hostedCheckoutError('CONTRAST_TOO_LOW', 'colors', { problems });
        }
      }
      const [row] = await db
        .update(schema.hostedCheckoutSettings)
        .set({
          ...patch,
          ...actor(context),
          version: sql`${schema.hostedCheckoutSettings.version} + 1`,
          updated_at: new Date(),
        })
        .where(eq(schema.hostedCheckoutSettings.environment_id, environment.id))
        .returning();
      const after = row as SettingsRow;
      const changes = diffFields(before, after, SETTINGS_FIELDS);
      await writeAudit(deps.audit, context, {
        operation: 'hosted_checkout_settings.update',
        action: 'update',
        resource: { type: 'hosted_checkout_settings', id: environment.id },
        before,
        after,
      });
      await emit(context, 'hosted_checkout.settings_updated', environment.id, {
        scope: 'environment',
        channel_id: null,
        changed_fields: Object.keys(changes),
      });
      return present(context, after);
    }) satisfies OperationHandler<typeof hostedCheckoutSettingsUpdate>,

    translationUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      await settingsRow(environment.id);
      const locales = await invoke(handlers, environmentLocaleList, {}, context);
      const match = locales.items.find(
        (item) => item.is_active && item.locale.toLowerCase() === input.locale.toLowerCase(),
      );
      if (!match) {
        throw hostedCheckoutError('LOCALE_NOT_ENABLED', 'locale', { locale: input.locale });
      }
      const table = schema.hostedCheckoutSettingsTranslation;
      const key = and(eq(table.environment_id, environment.id), eq(table.locale, match.locale));
      const [before] = await db.select().from(table).where(key);
      const now = deps.now();
      let after: typeof before;
      if (input.notice === null) {
        await db.delete(table).where(key);
        after = undefined;
      } else {
        [after] = await db
          .insert(table)
          .values({
            environment_id: environment.id,
            locale: match.locale,
            notice: input.notice,
            updated_at: now,
          })
          .onConflictDoUpdate({
            target: [table.environment_id, table.locale],
            set: { notice: input.notice, updated_at: now },
          })
          .returning();
      }
      if ((before?.notice ?? null) !== input.notice) {
        await writeAudit(deps.audit, context, {
          operation: 'hosted_checkout_settings.translation_update',
          action: 'update',
          resource: { type: 'hosted_checkout_settings', id: environment.id },
          before: before ?? null,
          after: after ?? null,
          context: { locale: match.locale },
        });
        await emit(context, 'hosted_checkout.settings_updated', environment.id, {
          scope: 'environment',
          channel_id: null,
          changed_fields: ['notice'],
        });
      }
      return {
        locale: match.locale,
        notice: input.notice,
        updated_at: new Date(after?.updated_at ?? now).toISOString(),
      };
    }) satisfies OperationHandler<typeof hostedCheckoutSettingsTranslationUpdate>,

    channelSettingsList: (async (_input, context) => {
      const settings = await present(context, await settingsRow(environmentOf(context).id));
      return { items: settings.channels };
    }) satisfies OperationHandler<typeof hostedCheckoutChannelSettingsList>,

    channelSettingsUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const raw = decodePublicId('chn', input.channel_id);
      if (raw === undefined) throw notFound('channel_id');
      const channel = await invoke(handlers, channelGet, { id: input.channel_id }, context);
      const before = await channelSettingsRow(environment.id, raw);
      assertExpectedVersion(before.version, input.expected_version);
      const patch: Record<string, unknown> = {};
      for (const field of CHANNEL_FIELDS) {
        if (input[field] !== undefined) patch[field] = input[field];
      }
      if (input.allowed_return_origins !== undefined) {
        const origins = [];
        for (const value of input.allowed_return_origins) {
          const origin = originOf(value);
          if (!origin || (origin !== value.replace(/\/$/, '') && origin !== value)) {
            throw invalid('allowed_return_origins', 'ORIGIN_INVALID', { value });
          }
          origins.push(origin);
        }
        patch['allowed_return_origins'] = [...new Set(origins)];
      }
      const next = { ...before, ...patch };
      if (next.confirmation_mode === 'redirect') {
        if (!next.success_url_template) throw invalid('success_url_template', 'REQUIRED');
        const allowed = await allowedOrigins(context, input.channel_id, next);
        const sample = next.success_url_template.replace(/\{[a-z_]+\}/g, 'x');
        if (!allowed.has(originOf(sample) ?? '')) {
          throw hostedCheckoutError('RETURN_URL_NOT_ALLOWED', 'success_url_template');
        }
      }
      const [row] = await db
        .update(schema.hostedCheckoutChannelSettings)
        .set({
          ...patch,
          ...actor(context),
          version: sql`${schema.hostedCheckoutChannelSettings.version} + 1`,
          updated_at: new Date(),
        })
        .where(
          and(
            eq(schema.hostedCheckoutChannelSettings.environment_id, environment.id),
            eq(schema.hostedCheckoutChannelSettings.channel_id, raw),
          ),
        )
        .returning();
      const after = row as typeof before;
      const changes = diffFields(before, after, CHANNEL_FIELDS);
      await writeAudit(deps.audit, context, {
        operation: 'hosted_checkout_channel_settings.update',
        action: 'update',
        resource: { type: 'hosted_checkout_channel_settings', id: raw, display: channel.name },
        before,
        after,
      });
      await emit(context, 'hosted_checkout.settings_updated', environment.id, {
        scope: 'channel',
        channel_id: input.channel_id,
        changed_fields: Object.keys(changes),
      });
      return presentChannelSettings(
        after,
        channel.slug,
        checkoutBase(deps.platformUrl, environment.id),
      );
    }) satisfies OperationHandler<typeof hostedCheckoutChannelSettingsUpdate>,

    readiness: (async (_input, context) => readiness(context)) satisfies OperationHandler<
      typeof hostedCheckoutReadiness
    >,

    enable: (async (_input, context) => {
      const environment = environmentOf(context);
      const report = await readiness(context);
      const missing = report.checks
        .filter((c) => c.severity === 'blocking' && !c.passed)
        .map((c) => c.key);
      if (missing.length > 0) {
        throw hostedCheckoutError('HOSTED_CHECKOUT_NOT_READY', undefined, { missing });
      }
      const before = await settingsRow(environment.id);
      let keyId = before.publishable_key_id;
      if (keyId === null) {
        // The managed publishable key of the page (C-26 b), created on first enable.
        const key = await invoke(
          handlers,
          apiKeyCreate,
          {
            kind: 'publishable',
            name: 'Hosted checkout',
            // Every channel of the environment: the page serves each channel it is enabled for.
            channel_ids: (await channels(context)).map((channel) => channel.id),
          },
          context,
        );
        keyId = decodePublicId('key', key.id) ?? null;
      }
      const now = deps.now();
      const [row] = await db
        .update(schema.hostedCheckoutSettings)
        .set({
          status: 'enabled',
          enabled_at: now,
          publishable_key_id: keyId,
          ...actor(context),
          version: sql`${schema.hostedCheckoutSettings.version} + 1`,
          updated_at: now,
        })
        .where(eq(schema.hostedCheckoutSettings.environment_id, environment.id))
        .returning();
      await writeAudit(deps.audit, context, {
        operation: 'hosted_checkout.enable',
        action: 'execute',
        resource: { type: 'hosted_checkout_settings', id: environment.id },
        before,
        after: row as SettingsRow,
      });
      if (before.status !== 'enabled') {
        await emit(context, 'hosted_checkout.enabled', environment.id, {
          environment_id: encodePublicId('env', environment.id),
        });
      }
      return present(context, row as SettingsRow);
    }) satisfies OperationHandler<typeof hostedCheckoutEnable>,

    disable: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await settingsRow(environment.id);
      const [row] = await db
        .update(schema.hostedCheckoutSettings)
        .set({
          status: 'disabled',
          ...actor(context),
          version: sql`${schema.hostedCheckoutSettings.version} + 1`,
          updated_at: deps.now(),
        })
        .where(eq(schema.hostedCheckoutSettings.environment_id, environment.id))
        .returning();
      await writeAudit(deps.audit, context, {
        operation: 'hosted_checkout.disable',
        action: 'execute',
        resource: { type: 'hosted_checkout_settings', id: environment.id },
        before,
        after: row as SettingsRow,
        ...(input.reason ? { context: { reason: input.reason } } : {}),
      });
      if (before.status === 'enabled') {
        await emit(context, 'hosted_checkout.disabled', environment.id, {
          environment_id: encodePublicId('env', environment.id),
          reason: input.reason ?? null,
        });
      }
      return present(context, row as SettingsRow);
    }) satisfies OperationHandler<typeof hostedCheckoutDisable>,

    configGet: (async (input, context) => {
      const environment = environmentOf(context);
      const channel = await resolveStorefrontChannel(context, input);
      const { settings, channel: own } = await enabledFor(environment.id, channel.id);
      const brand = await store(context);
      const admin = await invoke(
        handlers,
        channelGet,
        { id: encodePublicId('chn', channel.id) },
        context,
      );
      return {
        channel: channel.slug,
        theme: theme(settings, brand).theme,
        notice: await noticeFor(environment.id, settings.notice, input.locale),
        store_url: own.store_url ?? admin.storefront_base_url ?? brand?.storefront_url ?? null,
        cart_url: own.cart_url,
        confirmation_mode: own.confirmation_mode,
        success_url_template:
          own.confirmation_mode === 'redirect' ? own.success_url_template : null,
        summary_on_mobile: settings.summary_on_mobile,
        order_page_enabled: settings.order_page_enabled,
        cart_permalinks_enabled: settings.cart_permalinks_enabled,
        permalink_max_lines: settings.permalink_max_lines,
        test_mode: environment.kind !== 'production',
      };
    }) satisfies OperationHandler<typeof hostedCheckoutConfigGet>,

    urlCreate: (async (input, context) => {
      // Authorized exactly like the checkout read (BR-F30-20): NOT_FOUND otherwise.
      const checkout = await invoke(
        handlers,
        storefrontCheckoutGet,
        { id: input.checkout_id },
        context,
      );
      return handoffUrl(context, checkout, {
        ...input,
        customerId: context.customer && checkout.customer ? checkout.customer.id : null,
      });
    }) satisfies OperationHandler<typeof hostedCheckoutUrlCreate>,

    urlCreateAdmin: (async (input, context) => {
      // §9.1: support staff send a shopper a link to an existing checkout. It carries no
      // customer: a customer-owned checkout opens on the sign-in panel (BR-F30-24).
      const checkout = await invoke(handlers, checkoutGet, { id: input.checkout_id }, context);
      return handoffUrl(context, checkout, { ...input, customerId: null });
    }) satisfies OperationHandler<typeof hostedCheckoutUrlCreateAdmin>,

    permalinkBuild: (async (input, context) => {
      const environment = environmentOf(context);
      const settings = await settingsRow(environment.id);
      if (!settings.cart_permalinks_enabled) throw hostedCheckoutError('PERMALINKS_DISABLED');
      if (input.items.length > settings.permalink_max_lines) {
        throw hostedCheckoutError('TOO_MANY_LINES', 'items', {
          maximum: settings.permalink_max_lines,
        });
      }
      const channel = await invoke(handlers, channelGet, { id: input.channel_id }, context);
      const warnings: { code: string; ref: string }[] = [];
      // SKUs become variant ids (F07 `variant.list`), so the link survives a SKU change.
      const skus = input.items.flatMap((item) => (item.sku === undefined ? [] : [item.sku]));
      const bySku = new Map<string, string>();
      if (skus.length > 0) {
        const found = await invoke(
          handlers,
          variantList,
          { first: 100, catalog_filter: { skus } },
          context,
        );
        for (const variant of found.items) {
          if (variant.sku !== null) bySku.set(variant.sku, variant.id);
        }
      }
      const lines: { id: string; sku: string | null; quantity: number }[] = [];
      for (const item of input.items) {
        if (item.sku !== undefined) {
          const id = bySku.get(item.sku);
          if (id === undefined) warnings.push({ code: 'VARIANT_NOT_FOUND', ref: item.sku });
          else lines.push({ id, sku: item.sku, quantity: item.quantity });
          continue;
        }
        const ref = item.variant_id ?? '';
        try {
          const variant = await invoke(handlers, variantGet, { id: ref }, context);
          lines.push({ id: variant.id, sku: variant.sku, quantity: item.quantity });
        } catch {
          warnings.push({ code: 'VARIANT_NOT_FOUND', ref });
        }
      }
      // A variant the channel does not sell is skipped when the link is opened (§8.7).
      const known = lines.flatMap((line) => (line.sku === null ? [] : [line.sku]));
      if (known.length > 0) {
        const sellable = await invoke(
          handlers,
          variantList,
          {
            first: 100,
            catalog_filter: { skus: known, purchasable: { channel: channel.slug, value: true } },
          },
          context,
        );
        const ok = new Set(sellable.items.map((variant) => variant.id));
        for (const line of lines) {
          if (line.sku !== null && !ok.has(line.id)) {
            warnings.push({ code: 'VARIANT_NOT_PURCHASABLE', ref: line.sku });
          }
        }
      }
      const query = new URLSearchParams({
        items: lines.map((line) => `${line.id}:${String(line.quantity)}`).join(','),
      });
      if (input.code !== undefined) query.set('code', input.code);
      if (input.locale !== undefined) query.set('locale', input.locale);
      const url = `${checkoutBase(deps.platformUrl, environment.id)}/cart/${channel.slug}?${query.toString().replaceAll('%3A', ':').replaceAll('%2C', ',')}`;
      const href = url.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      return {
        url,
        html_snippet: `<a href="${href}" class="buy-button">${PERMALINK_BUTTON_LABEL.source}</a>`,
        warnings,
      };
    }) satisfies OperationHandler<typeof hostedCheckoutPermalinkBuild>,

    handoffRedeem: (async (input, context) => {
      const environment = environmentOf(context);
      const settings = await settingsRow(environment.id);
      const actor = context.principal.actor;
      if (
        actor.type !== 'api_key' ||
        settings.publishable_key_id === null ||
        actor.id !== settings.publishable_key_id
      ) {
        throw hostedCheckoutError('HOSTED_CHECKOUT_KEY_REQUIRED');
      }
      const claims = verifyHandoff(
        handoffKey(deps.secret, environment.id),
        input.token,
        deps.now(),
      );
      if (claims.env !== environment.id) throw customerError('INVALID_TOKEN', 'token');
      await enabledFor(environment.id, claims.ch);
      if (!(await deps.nonces.claim(claims.jti))) {
        throw hostedCheckoutError('HANDOFF_ALREADY_USED');
      }
      // BR-F30-22: a customer token only for the customer the handoff named; F15 keeps answering
      // NOT_FOUND to it for a checkout that is no longer theirs.
      let customerToken: string | null = null;
      if (claims.cu !== null) {
        const customerId = decodePublicId('cus', claims.cu);
        if (customerId === undefined) throw customerError('INVALID_TOKEN', 'token');
        // A checkout that moved to another customer since stays NOT_FOUND for this token.
        customerToken = await deps.tokens.exchange(context, customerId, claims.ch);
      }
      return {
        checkout_id: claims.c,
        customer_token: customerToken,
        context: {
          visitor_id: claims.vid,
          session_id: claims.sid,
          consent: claims.cn,
          return_to: claims.rt,
          locale: claims.lc,
        },
      };
    }) satisfies OperationHandler<typeof hostedCheckoutHandoffRedeem>,
  };
}
