import type { Adapter, AdapterContext } from '../adapters.js';

// F24.12 the P0 couriers of Bosnia and Herzegovina, `bh_posta_express` and `bex_express` (F24 §9.9,
// 90 §K6), as F24 §9.6.3 shipping carriers. Neither carrier publishes its API: BH Pošta issues the
// BHPostExpress API credentials and specification with a service agreement, BEX Express on request.
// So the adapter is split in two:
// - this file, the §9.6.3 side: services, rates from the merchant's contract price table (F24 §16
//   "rates or contract tables", 90 §K6 "manual rates"), label purchase, void and tracking polls
//   normalized to F24/F17 shapes;
// - a `CourierApi` per carrier, the HTTP side. Until a carrier's API pack is in, its API is
//   `pendingCourierApi`: every call fails with UNAVAILABLE (`provider_code: api_pack_missing`), so a
//   connection cannot be created and nothing is sent anywhere. Tests replace it with a fake.
// The status code maps are empty for the same reason and every carrier status is `unknown` until
// the packs give the codes (F24 §9.9 rows say "(confirm)").
// Error `message`s are machine reasons (`weight_limit_exceeded`, `recipient_phone_required`, …), not
// English text: F17 maps the codes to its own errors and the dashboard renders F26 messages.

/** An error the carrier answered with, already in §9.6.1 terms; `message` is a machine reason. */
export class CourierApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly extra: { provider_code?: string; field?: string } = {},
  ) {
    super(message);
  }
}

export type CourierAddress = {
  name: string;
  company?: string | undefined;
  street: string;
  city: string;
  postal_code: string;
  country: string;
  phone?: string | undefined;
  email?: string | undefined;
};

export type CourierShipmentRequest = {
  reference: string;
  service_code: string;
  sender: CourierAddress;
  recipient: CourierAddress;
  packages: { weight_grams: number; length_mm: number; width_mm: number; height_mm: number }[];
  /** Cash on delivery in the carrier's currency (BAM), two decimals. */
  cod_amount?: string | undefined;
  note?: string | undefined;
  idempotency_key: string;
};

export type CourierShipment = {
  shipment_id: string;
  tracking_numbers: string[];
  /** One PDF with a page per package. */
  label_pdf_base64: string;
};

export type CourierTrackingEvent = {
  code: string;
  description: string;
  city?: string | undefined;
  occurred_at: string;
};

/** The carrier's HTTP API, one per carrier (written from its API pack). */
export type CourierApi = {
  /** An authenticated call that proves the credentials; returns the client account. */
  verify(context: AdapterContext): Promise<{ account_id: string; name: string }>;
  createShipment(
    context: AdapterContext,
    request: CourierShipmentRequest,
  ): Promise<CourierShipment>;
  cancelShipment(context: AdapterContext, shipmentId: string): Promise<void>;
  track(
    context: AdapterContext,
    trackingNumbers: string[],
  ): Promise<{ tracking_number: string; events: CourierTrackingEvent[] }[]>;
};

/** The API of a carrier whose API pack is not integrated yet: refuses every call. */
export function pendingCourierApi(): CourierApi {
  const refuse = (): Promise<never> =>
    Promise.reject(
      new CourierApiError('UNAVAILABLE', 'api_pack_missing', false, {
        provider_code: 'api_pack_missing',
      }),
    );
  return { verify: refuse, createShipment: refuse, cancelShipment: refuse, track: refuse };
}

export type TrackingStatus =
  | 'pre_transit'
  | 'in_transit'
  | 'out_for_delivery'
  | 'available_for_pickup'
  | 'delivered'
  | 'delivery_failed'
  | 'returned_to_sender'
  | 'exception'
  | 'cancelled'
  | 'unknown';

export type CourierProfile = {
  key: 'bh_posta_express' | 'bex_express';
  name: string;
  services: {
    code: string;
    name: string;
    type: 'courier';
    supports: string[];
    max_weight_grams?: number;
  }[];
  /** Carrier status code → normalized status; from the API pack. Unknown codes are `unknown`. */
  statuses: Readonly<Record<string, TrackingStatus>>;
  /** Public tracking page with `{number}`, or null while unknown. */
  trackingUrl: string | null;
};

/** The P0 couriers. Services and tracking pages are to confirm with each API pack. */
export const BIH_COURIERS: Record<CourierProfile['key'], CourierProfile> = {
  bh_posta_express: {
    key: 'bh_posta_express',
    name: 'BH Pošta Express',
    services: [{ code: 'express', name: 'BH Pošta Express', type: 'courier', supports: ['cod'] }],
    statuses: {},
    trackingUrl: null,
  },
  bex_express: {
    key: 'bex_express',
    name: 'BEX Express',
    services: [{ code: 'standard', name: 'BEX Express', type: 'courier', supports: ['cod'] }],
    statuses: {},
    trackingUrl: null,
  },
};

type Money = { amount: string; currency: string };
type PriceTable = {
  currency: string;
  bands: { max_weight_grams: number; amount: string }[];
  cod_fee?: string;
  estimated_days?: { min: number; max: number };
};

const DECIMAL = /^\d+(\.\d{1,4})?$/;

/** Amount in hundredths; the price table and COD amounts have at most two decimals that count. */
function cents(amount: string): number {
  return Math.round(Number(amount) * 100);
}
function fromCents(value: number): string {
  return (value / 100).toFixed(2);
}

function priceTableOf(settings: Readonly<Record<string, unknown>>): PriceTable | null {
  const table = settings['price_table'] as Partial<PriceTable> | undefined;
  if (!table || typeof table.currency !== 'string' || !Array.isArray(table.bands)) return null;
  const bands = table.bands
    .filter(
      (band): band is PriceTable['bands'][number] =>
        Number.isInteger(band.max_weight_grams) && DECIMAL.test(band.amount),
    )
    .toSorted((a, b) => a.max_weight_grams - b.max_weight_grams);
  if (bands.length === 0) return null;
  return {
    currency: table.currency,
    bands,
    ...(typeof table.cod_fee === 'string' && DECIMAL.test(table.cod_fee)
      ? { cod_fee: table.cod_fee }
      : {}),
    ...(table.estimated_days ? { estimated_days: table.estimated_days } : {}),
  };
}

type Address = Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function courierAddress(address: Address): CourierAddress {
  const name =
    [text(address['first_name']), text(address['last_name'])].filter(Boolean).join(' ') ||
    text(address['company_name']) ||
    text(address['name']);
  const street = [text(address['street_address_1']), text(address['street_address_2'])]
    .filter(Boolean)
    .join(', ');
  return {
    name,
    ...(text(address['company_name']) ? { company: text(address['company_name']) } : {}),
    street,
    city: text(address['city']),
    postal_code: text(address['postal_code']),
    country: text(address['country']),
    ...(text(address['phone']) ? { phone: text(address['phone']) } : {}),
    ...(text(address['email']) ? { email: text(address['email']) } : {}),
  };
}

function failure(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message, retryable: false, ...extra } };
}

function fromError(error: unknown) {
  if (error instanceof CourierApiError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        ...error.extra,
      },
    };
  }
  throw error;
}

/** Checks the address fields every BiH courier needs; the first missing one is the error. */
function missingField(address: CourierAddress, prefix: string): string | null {
  for (const key of ['name', 'street', 'city', 'postal_code'] as const) {
    if (address[key] === '') return `${prefix}.${key}`;
  }
  return null;
}

/** A §9.6.3 shipping adapter for one BiH courier over its `CourierApi`. */
export function createBihCourierAdapter(profile: CourierProfile, api: CourierApi): Adapter {
  const methods: Record<string, (context: AdapterContext, input: unknown) => Promise<unknown>> = {
    async test_connection(context) {
      try {
        const account = await api.verify(context);
        return {
          ok: true,
          account: { id: account.account_id, name: account.name, country: 'BA', currency: 'BAM' },
          warnings: priceTableOf(context.settings) ? [] : ['price_table_missing'],
        };
      } catch (error) {
        return fromError(error);
      }
    },

    list_services() {
      return Promise.resolve({ services: profile.services });
    },

    get_rates(context, raw) {
      const input = raw as {
        ship_to: Address | null;
        packages: { weight_grams: number }[];
        cod?: Money;
        services?: string[];
      };
      const table = priceTableOf(context.settings);
      if (!table) return Promise.resolve({ rates: [] });
      if (input.ship_to && text(input.ship_to['country']) !== 'BA') {
        return Promise.resolve({ rates: [] });
      }
      let total = 0;
      for (const item of input.packages) {
        const band = table.bands.find((entry) => item.weight_grams <= entry.max_weight_grams);
        if (!band) {
          return Promise.resolve(
            failure('WEIGHT_LIMIT_EXCEEDED', 'weight_limit_exceeded', { field: 'packages' }),
          );
        }
        total += cents(band.amount);
      }
      // F24 §9.6.3 lets a caller ask for COD (`cod?: Money`), but F17's callers (live checkout
      // rates, `shipment_label.quote`) do not send it: the payment method is not known when the
      // delivery is priced. So `cod_fee` only applies to callers that pass `cod` (F24 §9.9.2 note).
      if (input.cod && table.cod_fee) total += cents(table.cod_fee);
      const wanted = input.services ? new Set(input.services) : null;
      return Promise.resolve({
        rates: profile.services
          .filter((service) => !wanted || wanted.has(service.code))
          .map((service) => ({
            service_code: service.code,
            service_name: service.name,
            amount: { amount: fromCents(total), currency: table.currency },
            estimated_days: table.estimated_days ?? { min: 1, max: 2 },
          })),
      });
    },

    async purchase_label(context, raw) {
      const input = raw as {
        shipment_ref: { fulfillment_id: string; order_number: string };
        service_code: string;
        sender: Address;
        recipient: Address;
        packages: CourierShipmentRequest['packages'];
        cod?: Money;
        insurance?: Money;
        reference_text?: string;
        label_format: string;
        idempotency_key: string;
      };
      if (!profile.services.some((service) => service.code === input.service_code)) {
        return failure('SERVICE_UNAVAILABLE', 'service_unknown', { field: 'service_code' });
      }
      if (input.label_format !== 'pdf') {
        return failure('INVALID_REQUEST', 'label_format_not_supported', { field: 'label_format' });
      }
      if (input.insurance) {
        return failure('UNSUPPORTED', 'insurance_not_supported', { field: 'insurance' });
      }
      if (input.cod && input.cod.currency !== 'BAM') {
        return failure('COD_NOT_SUPPORTED', 'cod_currency_not_supported', { field: 'cod' });
      }
      const sender = courierAddress(input.sender);
      const recipient = courierAddress(input.recipient);
      const missing = missingField(sender, 'sender') ?? missingField(recipient, 'recipient');
      if (missing) return failure('ADDRESS_INVALID', 'address_incomplete', { field: missing });
      if (recipient.country !== 'BA') {
        return failure('ADDRESS_INVALID', 'country_not_served', { field: 'recipient.country' });
      }
      if (!recipient.phone) {
        return failure('ADDRESS_INVALID', 'recipient_phone_required', {
          field: 'recipient.phone',
        });
      }
      try {
        const shipment = await api.createShipment(context, {
          reference: input.reference_text ?? input.shipment_ref.order_number,
          service_code: input.service_code,
          sender,
          recipient,
          packages: input.packages,
          ...(input.cod ? { cod_amount: fromCents(cents(input.cod.amount)) } : {}),
          idempotency_key: input.idempotency_key,
        });
        const first = shipment.tracking_numbers[0] ?? null;
        return {
          carrier_shipment_id: shipment.shipment_id,
          tracking_numbers: shipment.tracking_numbers,
          tracking_url:
            profile.trackingUrl && first ? profile.trackingUrl.replace('{number}', first) : null,
          labels: [
            {
              // One PDF with a page per package, delivered as the first package's document
              // (F17 reads `package_index` zero-based).
              package_index: 0,
              document: { content_type: 'application/pdf', data_base64: shipment.label_pdf_base64 },
            },
          ],
        };
      } catch (error) {
        return fromError(error);
      }
    },

    async void_label(context, raw) {
      const input = raw as { carrier_shipment_id: string };
      try {
        await api.cancelShipment(context, input.carrier_shipment_id);
        return { voided: true };
      } catch (error) {
        return fromError(error);
      }
    },

    async poll_tracking(context, raw) {
      const input = raw as { tracking_numbers: string[] };
      try {
        const found = await api.track(context, input.tracking_numbers.slice(0, 50));
        return {
          results: found.map((entry) => {
            const events = entry.events
              .map((event) => ({
                status: profile.statuses[event.code] ?? 'unknown',
                carrier_status_code: event.code,
                description: event.description,
                ...(event.city ? { location: { city: event.city, country: 'BA' } } : {}),
                occurred_at: event.occurred_at,
              }))
              .toSorted((a, b) => a.occurred_at.localeCompare(b.occurred_at));
            return {
              tracking_number: entry.tracking_number,
              status: events.at(-1)?.status ?? 'unknown',
              events,
            };
          }),
        };
      } catch (error) {
        return fromError(error);
      }
    },
  };

  return {
    call(method, context, input) {
      const fn = methods[method];
      if (!fn) {
        return Promise.resolve(
          failure('UNSUPPORTED', 'method_not_supported', { details: { method } }),
        );
      }
      return fn(context, input);
    },
  };
}
