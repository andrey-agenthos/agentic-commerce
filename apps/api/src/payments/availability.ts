import type { AvailablePaymentMethod } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { parseAmount } from './money.js';
import type { DeliveryKind } from './ports.js';
import { astId, cpyId, pgcId, type GatewayRow } from './support.js';

// F16 §8.1 available payment methods: the rules of a channel's methods applied to one shopper.
// The app chain (`payment.list_gateways`, `checkout.filter_payment_methods`) joins with F16.3/F04.

type MethodRow = schema.ChannelPaymentMethodRow;
export type Candidate = { method: MethodRow; gateway: GatewayRow };

/** Who pays and for what, as §8.1 reads it. Amounts are 4-decimal units. */
export type AvailabilityContext = {
  /** Remaining amount due of the checkout or order. */
  amount: bigint;
  currency: string;
  billingCountry: string | null;
  shippingCountry: string | null;
  /** The channel's default country, used when no address is known. */
  defaultCountry: string;
  customerId: string | null;
  customerGroupIds: readonly string[];
  deliveryKind: DeliveryKind | null;
  /** A checkout, or an order that is not paid yet (offline methods). */
  target: 'checkout' | 'order';
  orderUnpaid: boolean;
  /** Failed attempts of the target per channel payment method (BR-F16-15). */
  failedAttempts: ReadonlyMap<string, number>;
  isProduction: boolean;
  allowTestGatewaysInProduction: boolean;
};

/** The method rows of a channel with their gateways (not deleted), in shopper order. */
export async function channelCandidates(channelId: string): Promise<Candidate[]> {
  const rows = await db
    .select({ method: schema.channelPaymentMethod, gateway: schema.paymentGatewayConfig })
    .from(schema.channelPaymentMethod)
    .innerJoin(
      schema.paymentGatewayConfig,
      sql`${schema.paymentGatewayConfig.id} = ${schema.channelPaymentMethod.gateway_config_id}`,
    )
    .where(
      sql`${schema.channelPaymentMethod.channel_id} = ${channelId} and ${schema.paymentGatewayConfig.deleted_at} is null`,
    )
    .orderBy(
      schema.channelPaymentMethod.sort,
      schema.channelPaymentMethod.display_name,
      schema.channelPaymentMethod.id,
    );
  return rows;
}

/** §8.1 filter, in order; pure. */
export function filterMethods(
  candidates: readonly Candidate[],
  context: AvailabilityContext,
): Candidate[] {
  const country = context.billingCountry ?? context.shippingCountry ?? context.defaultCountry;
  const groups = new Set(context.customerGroupIds);
  return candidates.filter(({ method: m, gateway: g }) => {
    if (!m.is_enabled) return false;
    if (g.status !== 'active') return false;
    if (g.mode !== 'live' && context.isProduction && !context.allowTestGatewaysInProduction) {
      return false;
    }
    if (g.supported_currencies.length > 0 && !g.supported_currencies.includes(context.currency)) {
      return false;
    }
    if (!g.supported_method_types.includes(m.method_type)) return false;
    if (m.countries.length > 0 && !m.countries.includes(country)) return false;
    if (m.excluded_countries.includes(country)) return false;
    if (
      m.requires_shipping_country_match &&
      (context.shippingCountry === null || !m.countries.includes(context.shippingCountry))
    ) {
      return false;
    }
    if (m.min_amount !== null && context.amount < parseAmount(m.min_amount)) return false;
    if (m.max_amount !== null && context.amount > parseAmount(m.max_amount)) return false;
    if (m.customer_group_ids.length > 0 && !m.customer_group_ids.some((id) => groups.has(id))) {
      return false;
    }
    if (m.excluded_customer_group_ids.some((id) => groups.has(id))) return false;
    if (!m.allow_guest && context.customerId === null) return false;
    if (
      m.delivery_kinds.length > 0 &&
      (context.deliveryKind === null || !m.delivery_kinds.includes(context.deliveryKind))
    ) {
      return false;
    }
    if ((context.failedAttempts.get(m.id) ?? 0) >= m.max_attempts_per_checkout) return false;
    if (m.allows_unpaid_completion && context.target === 'order' && !context.orderUnpaid) {
      return false;
    }
    return true;
  });
}

type TranslationRow = schema.ChannelPaymentMethodTranslationRow;

/** Published translations of methods in one locale (01 §11: fallback to the default texts). */
export async function publishedTranslations(
  methodIds: readonly string[],
  locale: string | undefined,
): Promise<Map<string, TranslationRow>> {
  const out = new Map<string, TranslationRow>();
  if (locale === undefined || methodIds.length === 0) return out;
  const rows = await db
    .select()
    .from(schema.channelPaymentMethodTranslation)
    .where(
      sql`${schema.channelPaymentMethodTranslation.channel_payment_method_id} in (${sql.join(
        methodIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) and ${schema.channelPaymentMethodTranslation.locale} = ${locale}
        and ${schema.channelPaymentMethodTranslation.status} = 'published'`,
    );
  for (const row of rows) out.set(row.channel_payment_method_id, row);
  return out;
}

/** The shopper shape of §8.1, translated when a published translation exists. */
export async function presentAvailable(
  candidates: readonly Candidate[],
  locale: string | undefined,
): Promise<AvailablePaymentMethod[]> {
  const translations = await publishedTranslations(
    candidates.map((candidate) => candidate.method.id),
    locale,
  );
  return candidates.map(({ method, gateway }) => {
    const t = translations.get(method.id);
    return {
      id: cpyId(method.id),
      gateway: { id: pgcId(gateway.id), name: gateway.name, kind: gateway.kind },
      method_type: method.method_type,
      display_name: t?.display_name ?? method.display_name,
      description: t?.description ?? method.description,
      instructions: t?.instructions ?? method.instructions,
      icon_asset_id: method.icon_asset_id ? astId(method.icon_asset_id) : null,
      is_default: method.is_default,
      is_test: gateway.mode === 'test',
      express_enabled: method.express_enabled,
      save_method_mode: method.save_method_mode,
      requires_billing_address: method.requires_billing_address,
      allows_unpaid_completion: method.allows_unpaid_completion,
      saved_methods: [],
      options: null,
    };
  });
}
