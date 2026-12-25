// F04 §9.6: the sync extension points of the registry table. Request `data` is built by the owning
// module (open objects here; the owner's spec section is normative); responses are validated.
// Points of other modules (`address.validate`, `discount.evaluate_external`, …) are declared by
// their owners when they call them.
import { z } from 'zod';
import { extensionPointRegistry } from '../extension-points.js';

const Data = z.record(z.string(), z.unknown());
const Decimal = z.string().regex(/^-?\d+(\.\d+)?$/);
const Exclusions = z.object({
  excluded: z.array(z.object({ id: z.string().min(1), reason: z.string().max(500).optional() })),
});

// -- Taxes (F12/F15/F18) ------------------------------------------------------------------------

const TaxRequest = z
  .object({
    document: Data,
    lines: z.array(z.object({ id: z.string() }).loose()),
    shipping: Data.nullish(),
  })
  .loose();
const TaxedAmount = { total_net: Decimal, total_gross: Decimal, tax_rate: Decimal };
const TaxResponse = z.object({
  lines: z.array(z.object({ id: z.string(), ...TaxedAmount })),
  shipping: z.object(TaxedAmount).nullish(),
});

/** Every request line answered exactly once; gross never below net (§9.6 validation). */
function checkTaxes(
  request: z.output<typeof TaxRequest>,
  response: z.output<typeof TaxResponse>,
): string | null {
  const asked = request.lines.map((line) => line.id);
  const answered = response.lines.map((line) => line.id);
  if (new Set(answered).size !== answered.length) return 'line_answered_twice';
  if (asked.length !== answered.length || asked.some((id) => !answered.includes(id))) {
    return 'lines_do_not_match';
  }
  const amounts = [...response.lines, ...(response.shipping ? [response.shipping] : [])];
  if (amounts.some((a) => Number(a.total_gross) - Number(a.total_net) < 0)) return 'negative_tax';
  return null;
}

export const checkoutCalculateTaxes = extensionPointRegistry.define({
  key: 'checkout.calculate_taxes',
  ownerModule: 'F12',
  description: 'Calculates the taxes of a checkout in a channel whose tax strategy is a tax app.',
  multiplicity: 'exclusive',
  timeoutMs: 10_000,
  cacheTtlSeconds: 300,
  failureMode: 'fail_closed',
  requiredPermission: 'taxes:read',
  request: TaxRequest,
  response: TaxResponse,
  validate: checkTaxes,
});

export const orderCalculateTaxes = extensionPointRegistry.define({
  key: 'order.calculate_taxes',
  ownerModule: 'F12',
  description: 'Calculates the taxes of a draft order or an order edit.',
  multiplicity: 'exclusive',
  failureMode: 'fail_closed',
  requiredPermission: 'taxes:read',
  request: TaxRequest,
  response: TaxResponse,
  validate: checkTaxes,
});

// -- Shipping (F17) -----------------------------------------------------------------------------

export const ExternalShippingMethodSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  amount: Decimal,
  currency: z.string().length(3),
  min_delivery_days: z.number().int().min(0).nullish(),
  max_delivery_days: z.number().int().min(0).nullish(),
  requires_pickup_point: z.boolean().optional(),
  description: z.string().max(2000).nullish(),
  /** `txc_…`; an unknown tax class drops the method (F17 BR-F17-26). */
  tax_class_id: z.string().max(300).nullish(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type ExternalShippingMethod = z.infer<typeof ExternalShippingMethodSchema>;

export const shippingListMethodsForCheckout = extensionPointRegistry.define({
  key: 'shipping.list_methods_for_checkout',
  ownerModule: 'F17',
  description: 'Adds the app’s delivery methods to those a checkout can choose from.',
  multiplicity: 'chain',
  cacheTtlSeconds: 300,
  failureMode: 'fail_open',
  requiredPermission: 'shipping:read',
  request: Data,
  response: z.array(ExternalShippingMethodSchema).max(100),
});

export const checkoutFilterShippingMethods = extensionPointRegistry.define({
  key: 'checkout.filter_shipping_methods',
  ownerModule: 'F17',
  description: 'Excludes delivery methods from a checkout after the list was computed.',
  multiplicity: 'chain',
  timeoutMs: 5_000,
  cacheTtlSeconds: 120,
  failureMode: 'fail_open',
  requiredPermission: 'shipping:read',
  request: Data,
  response: Exclusions,
});

export const orderFilterShippingMethods = extensionPointRegistry.define({
  key: 'order.filter_shipping_methods',
  ownerModule: 'F17',
  description: 'Excludes delivery methods from a draft order.',
  multiplicity: 'chain',
  timeoutMs: 5_000,
  cacheTtlSeconds: 120,
  failureMode: 'fail_open',
  requiredPermission: 'shipping:read',
  request: Data,
  response: Exclusions,
});

// -- Carriers implemented by apps (F17 §9.8, `carrier_account.carrier = custom_app`) ------------

/** A carrier service as adapters describe it (F24 §9.6.3 `list_services`). */
export const CarrierAdapterServiceSchema = z.object({
  code: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  type: z
    .enum(['courier', 'locker', 'parcel_shop', 'post_office', 'same_day', 'pallet'])
    .optional(),
  requires_pickup_point: z.boolean().optional(),
  supports: z.array(z.string().max(40)).max(20).optional(),
  max_weight_grams: z.number().nonnegative().nullish(),
  max_dimensions_mm: z
    .object({
      l: z.number().nonnegative(),
      w: z.number().nonnegative(),
      h: z.number().nonnegative(),
    })
    .nullish(),
});

/** F17 §9.8 `describe()`: capabilities in F24 §9.6.3 terms, services and label formats. */
export const CarrierDescriptionSchema = z.object({
  capabilities: z.array(z.string().max(60)).max(40),
  services: z.array(CarrierAdapterServiceSchema).max(100),
  label_formats: z
    .array(z.enum(['pdf', 'zpl', 'png']))
    .max(3)
    .optional(),
});

export const carrierDescribe = extensionPointRegistry.define({
  key: 'carrier.describe',
  ownerModule: 'F17',
  description: 'Describes an app carrier: its capabilities, services and label formats.',
  multiplicity: 'exclusive',
  timeoutMs: 10_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_closed',
  requiredPermission: 'shipping:read',
  request: Data,
  response: CarrierDescriptionSchema,
});

export const carrierValidateCredentials = extensionPointRegistry.define({
  key: 'carrier.validate_credentials',
  ownerModule: 'F17',
  description: 'Checks that an app carrier can act for the carrier account (its own credentials).',
  multiplicity: 'exclusive',
  timeoutMs: 10_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_closed',
  requiredPermission: 'shipping:read',
  request: Data,
  response: z.object({
    ok: z.boolean(),
    error: z.object({ code: z.string().max(64), message: z.string().max(1000) }).nullish(),
  }),
});

/** F24 §9.6.3 `get_rates` output: the rates of a connector carrier (F17.8). */
export const CarrierAdapterRatesSchema = z.object({
  rates: z
    .array(
      z.object({
        service_code: z.string().min(1).max(100),
        service_name: z.string().max(200).nullish(),
        amount: z.object({ amount: Decimal, currency: z.string().length(3) }),
        estimated_days: z
          .object({
            min: z.number().int().min(0).max(90).nullish(),
            max: z.number().int().min(0).max(90).nullish(),
          })
          .nullish(),
        delivery_date: z.iso.date().nullish(),
        carrier_reference: z.string().max(500).nullish(),
        expires_at: z.iso.datetime({ offset: true }).nullish(),
      }),
    )
    .max(100),
});

/** F17 §9.8 `quote_rates` output of an app carrier: one quote per service. */
export const CarrierRateQuoteSchema = z.object({
  service_code: z.string().min(1).max(100),
  amount: Decimal,
  currency: z.string().length(3),
  transit_days_min: z.number().int().min(0).max(90).nullish(),
  transit_days_max: z.number().int().min(0).max(90).nullish(),
  estimated_delivery_on: z.iso.date().nullish(),
  rate_reference: z.string().max(500).nullish(),
  expires_at: z.iso.datetime({ offset: true }).nullish(),
  surcharges: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
});

export const carrierQuoteRates = extensionPointRegistry.define({
  key: 'carrier.quote_rates',
  ownerModule: 'F17',
  description: 'Live rates of an app carrier for a shipment (F17 §8.8), on the checkout path.',
  multiplicity: 'exclusive',
  timeoutMs: 8_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_open',
  requiredPermission: 'shipping:read',
  request: Data,
  response: z.array(CarrierRateQuoteSchema).max(100),
});

/** A binary document of an adapter (F24 §9.6): inline base64 or a URL that expires. */
export const CarrierDocumentSchema = z.union([
  z.object({
    content_type: z.string().min(1).max(100),
    data_base64: z.string().min(1).max(14_000_000),
  }),
  z.object({
    content_type: z.string().min(1).max(100),
    url: z.url().max(2000),
    expires_at: z.iso.datetime({ offset: true }).nullish(),
  }),
]);
export type CarrierDocument = z.infer<typeof CarrierDocumentSchema>;

const CarrierMoney = z.object({ amount: Decimal, currency: z.string().length(3) });

/** F24 §9.6.3 `purchase_label` output (F17.10), the same for app carriers (`carrier.purchase_label`). */
export const CarrierAdapterLabelSchema = z.object({
  carrier_shipment_id: z.string().min(1).max(200),
  tracking_numbers: z.array(z.string().min(1).max(100)).min(1).max(50),
  tracking_url: z.url().max(2000).nullish(),
  labels: z
    .array(
      z.object({ package_index: z.number().int().min(0).max(49), document: CarrierDocumentSchema }),
    )
    .max(50),
  documents: z
    .array(
      z.object({
        type: z.enum(['customs', 'commercial_invoice', 'return_instructions']),
        document: CarrierDocumentSchema,
      }),
    )
    .max(10)
    .optional(),
  cost: CarrierMoney.nullish(),
  cost_breakdown: z
    .array(z.object({ code: z.string().max(40), label: z.string().max(200), amount: Decimal }))
    .max(20)
    .optional(),
  estimated_delivery: z.iso.date().nullish(),
});
export type CarrierAdapterLabel = z.infer<typeof CarrierAdapterLabelSchema>;

/** F24 §9.6.3 `void_label` output; an app carrier may also answer `pending` or `rejected` (§9.8). */
export const CarrierAdapterVoidSchema = z.object({
  voided: z.boolean(),
  status: z.enum(['voided', 'rejected', 'pending']).optional(),
  refund_expected: CarrierMoney.nullish(),
});

export const carrierPurchaseLabel = extensionPointRegistry.define({
  key: 'carrier.purchase_label',
  ownerModule: 'F17',
  description:
    'Buys a shipping label from an app carrier (F17 §8.14); idempotent by `idempotency_key`.',
  multiplicity: 'exclusive',
  timeoutMs: 20_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_closed',
  requiredPermission: 'shipping:labels',
  request: Data,
  response: CarrierAdapterLabelSchema,
});

export const carrierVoidLabel = extensionPointRegistry.define({
  key: 'carrier.void_label',
  ownerModule: 'F17',
  description: 'Voids a label bought from an app carrier (F17 BR-F17-38).',
  multiplicity: 'exclusive',
  timeoutMs: 15_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_closed',
  requiredPermission: 'shipping:labels',
  request: Data,
  response: CarrierAdapterVoidSchema,
});

/**
 * One carrier tracking event (F24 §9.6.3 `poll_tracking` / `parse_webhook` `tracking.updated`, F17
 * §9.8 `track`). `status` is the adapter's normalized status (F24 `TrackingStatus` or the F17
 * status of §8.11); without it F17 maps `carrier_status_code` through the carrier's map (§8.11).
 */
export const CarrierTrackingEventSchema = z.object({
  status: z.string().min(1).max(40).nullish(),
  exception_reason: z.string().min(1).max(40).nullish(),
  carrier_status_code: z.string().min(1).max(100).nullish(),
  carrier_status_text: z.string().max(500).nullish(),
  description: z.string().max(1000).nullish(),
  location: z
    .object({
      city: z.string().max(200).nullish(),
      postal_code: z.string().max(20).nullish(),
      country: z.string().max(2).nullish(),
      facility: z.string().max(200).nullish(),
      latitude: z.number().min(-90).max(90).nullish(),
      longitude: z.number().min(-180).max(180).nullish(),
    })
    .nullish(),
  occurred_at: z.iso.datetime({ offset: true }),
});
export type CarrierTrackingEvent = z.infer<typeof CarrierTrackingEventSchema>;

/** The tracking of one number: its events and the carrier's delivery estimate. */
export const CarrierTrackingResultSchema = z.object({
  tracking_number: z.string().min(1).max(100),
  status: z.string().min(1).max(40).nullish(),
  events: z.array(CarrierTrackingEventSchema).max(500),
  estimated_delivery: z.iso.date().nullish(),
});
export type CarrierTrackingResult = z.infer<typeof CarrierTrackingResultSchema>;

/** F24 §9.6.3 `poll_tracking` output (≤ 50 numbers a call); the same for `carrier.track`. */
export const CarrierTrackingPageSchema = z.object({
  results: z.array(CarrierTrackingResultSchema).max(50),
});

export const carrierTrack = extensionPointRegistry.define({
  key: 'carrier.track',
  ownerModule: 'F17',
  description:
    'Tracking of up to 50 tracking numbers of an app carrier (F17 §8.11 polling scheduler).',
  multiplicity: 'exclusive',
  timeoutMs: 20_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_open',
  requiredPermission: 'shipping:read',
  request: Data,
  response: CarrierTrackingPageSchema,
});

/** A pickup point as adapters return it (F24 §9.6.3 `search_pickup_points`, `sync_pickup_points`). */
export const CarrierAdapterPickupPointSchema = z.object({
  external_id: z.string().min(1).max(64),
  /** The F17 provider when an aggregator returns points of several networks. */
  provider: z
    .string()
    .regex(/^[a-z0-9_]{2,40}$/)
    .optional(),
  name: z.string().min(1).max(200),
  type: z.enum(['locker', 'parcel_shop', 'shop', 'post_office', 'depot']),
  address: z.object({
    street_address_1: z.string().max(256).optional(),
    street_address_2: z.string().max(256).optional(),
    city: z.string().max(256).optional(),
    postal_code: z.string().max(20).optional(),
    country: z.string().length(2),
    country_area: z.string().max(128).optional(),
  }),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  location_description: z.string().max(500).nullish(),
  /** `[{day: mon..sun, open: "HH:MM", close: "HH:MM"}]`. */
  opening_hours: z
    .array(
      z.object({
        day: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
        open: z.string().regex(/^\d{2}:\d{2}$/),
        close: z.string().regex(/^\d{2}:\d{2}$/),
      }),
    )
    .max(28)
    .nullish(),
  is_24_7: z.boolean().optional(),
  /** `cod`, `return`, `send`, `accessible`. */
  capabilities: z.array(z.string().max(40)).max(20).optional(),
  status: z.enum(['operational', 'limited', 'closed']).optional(),
  max_parcel: z
    .object({
      length_mm: z.number().nonnegative().optional(),
      width_mm: z.number().nonnegative().optional(),
      height_mm: z.number().nonnegative().optional(),
      weight_grams: z.number().nonnegative().optional(),
    })
    .nullish(),
});
export type CarrierAdapterPickupPoint = z.infer<typeof CarrierAdapterPickupPointSchema>;

export const CarrierPickupPointPageSchema = z.object({
  points: z.array(CarrierAdapterPickupPointSchema).max(1000),
  next_cursor: z.string().max(500).nullish(),
});

export const carrierSearchPickupPoints = extensionPointRegistry.define({
  key: 'carrier.search_pickup_points',
  ownerModule: 'F17',
  description: 'Live pickup point search of an app carrier (F17 §8.13).',
  multiplicity: 'exclusive',
  timeoutMs: 5_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_open',
  requiredPermission: 'shipping:read',
  request: Data,
  response: CarrierPickupPointPageSchema,
});

export const carrierSyncPickupPoints = extensionPointRegistry.define({
  key: 'carrier.sync_pickup_points',
  ownerModule: 'F17',
  description: 'One page of the pickup point directory of an app carrier, for a country.',
  multiplicity: 'exclusive',
  timeoutMs: 20_000,
  cacheTtlSeconds: 0,
  failureMode: 'fail_closed',
  requiredPermission: 'shipping:read',
  request: Data,
  response: CarrierPickupPointPageSchema,
});

// -- Payments (F16 §2.3, §9.6) -------------------------------------------------------------------

export const PAYMENT_SESSION_RESULTS = [
  'AUTHORIZATION_SUCCESS',
  'AUTHORIZATION_FAILURE',
  'AUTHORIZATION_REQUEST',
  'AUTHORIZATION_ACTION_REQUIRED',
  'CHARGE_SUCCESS',
  'CHARGE_FAILURE',
  'CHARGE_REQUEST',
  'CHARGE_ACTION_REQUIRED',
] as const;
export const PAYMENT_ACTION_RESULTS = [
  'CHARGE_SUCCESS',
  'CHARGE_FAILURE',
  'REFUND_SUCCESS',
  'REFUND_FAILURE',
  'CANCEL_SUCCESS',
  'CANCEL_FAILURE',
] as const;

const Text = z.string().max(2000).nullish();
export const PaymentSessionResponseSchema = z.object({
  result: z.enum(PAYMENT_SESSION_RESULTS),
  amount: Decimal.nullish(),
  psp_reference: z.string().max(512).nullish(),
  message: Text,
  failure_code: z.string().max(64).nullish(),
  action: z.record(z.string(), z.unknown()).nullish(),
  data: z.record(z.string(), z.unknown()).nullish(),
  external_url: z.string().max(2048).nullish(),
  payment_method_details: z.record(z.string(), z.unknown()).nullish(),
});
/** `null` (or no `result`) means the app will report the outcome later (deferred). */
export const PaymentActionResponseSchema = z
  .object({
    result: z.enum(PAYMENT_ACTION_RESULTS).nullish(),
    amount: Decimal.nullish(),
    psp_reference: z.string().max(512).nullish(),
    message: Text,
  })
  .nullable();
const GatewayInitializeResponse = z.object({ data: z.record(z.string(), z.unknown()).nullish() });

function paymentPoint<Res extends z.ZodType>(
  key: string,
  description: string,
  response: Res,
  options: {
    timeoutMs?: number;
    cacheTtlSeconds?: number;
    multiplicity?: 'exclusive' | 'chain';
    failureMode: 'fail_open' | 'fail_closed' | 'deferred';
  },
) {
  return extensionPointRegistry.define({
    key,
    ownerModule: 'F16',
    description,
    multiplicity: options.multiplicity ?? 'exclusive',
    timeoutMs: options.timeoutMs ?? 20_000,
    cacheTtlSeconds: options.cacheTtlSeconds ?? 0,
    failureMode: options.failureMode,
    requiredPermission: 'payments:write',
    request: Data,
    response,
  });
}

export const checkoutFilterPaymentMethods = paymentPoint(
  'checkout.filter_payment_methods',
  'Excludes payment methods from a checkout.',
  Exclusions,
  { multiplicity: 'chain', timeoutMs: 5_000, cacheTtlSeconds: 120, failureMode: 'fail_open' },
);
export const paymentListGateways = paymentPoint(
  'payment.list_gateways',
  'Lists the gateways an app offers to the storefront.',
  z.array(z.object({ id: z.string().min(1), name: z.string() }).loose()).max(50),
  { multiplicity: 'chain', timeoutMs: 5_000, cacheTtlSeconds: 60, failureMode: 'fail_open' },
);
export const paymentGatewayInitializeSession = paymentPoint(
  'payment.gateway_initialize_session',
  'Returns the client configuration of an app gateway.',
  GatewayInitializeResponse,
  { timeoutMs: 10_000, failureMode: 'fail_closed' },
);
export const paymentTransactionInitializeSession = paymentPoint(
  'payment.transaction_initialize_session',
  'Starts a payment for a checkout or an order.',
  PaymentSessionResponseSchema,
  { failureMode: 'fail_closed' },
);
export const paymentTransactionProcessSession = paymentPoint(
  'payment.transaction_process_session',
  'Continues a payment after the customer acted.',
  PaymentSessionResponseSchema,
  { failureMode: 'fail_closed' },
);
export const paymentTransactionChargeRequested = paymentPoint(
  'payment.transaction_charge_requested',
  'Captures an authorized payment.',
  PaymentActionResponseSchema,
  { failureMode: 'deferred' },
);
export const paymentTransactionRefundRequested = paymentPoint(
  'payment.transaction_refund_requested',
  'Refunds a charged payment.',
  PaymentActionResponseSchema,
  { failureMode: 'deferred' },
);
export const paymentTransactionCancelRequested = paymentPoint(
  'payment.transaction_cancel_requested',
  'Voids an authorization.',
  PaymentActionResponseSchema,
  { failureMode: 'deferred' },
);
export const paymentListStoredMethods = paymentPoint(
  'payment.list_stored_methods',
  'Lists the saved payment methods of a customer.',
  z.array(z.object({ id: z.string().min(1) }).loose()).max(100),
  { timeoutMs: 5_000, cacheTtlSeconds: 60, failureMode: 'fail_open' },
);
export const paymentStoredMethodDeleteRequested = paymentPoint(
  'payment.stored_method_delete_requested',
  'Deletes a saved payment method of a customer.',
  z.object({ result: z.string() }).loose(),
  { timeoutMs: 10_000, failureMode: 'fail_closed' },
);
export const paymentTokenizationInitializeSession = paymentPoint(
  'payment.tokenization_initialize_session',
  'Starts saving a payment method without a payment.',
  z.object({ result: z.string() }).loose(),
  { failureMode: 'fail_closed' },
);
export const paymentTokenizationProcessSession = paymentPoint(
  'payment.tokenization_process_session',
  'Continues saving a payment method.',
  z.object({ result: z.string() }).loose(),
  { failureMode: 'fail_closed' },
);

// -- Catalog, pricing, recommendations, checkout, integrations ------------------------------------

export const stockAvailabilityOverride = extensionPointRegistry.define({
  key: 'stock.availability_override',
  ownerModule: 'F10',
  description: 'Overrides the storefront availability of variants (dropship, marketplace stock).',
  multiplicity: 'exclusive',
  timeoutMs: 3_000,
  cacheTtlSeconds: 60,
  failureMode: 'fail_open',
  requiredPermission: 'inventory:read',
  request: Data,
  response: z.object({
    variants: z.array(
      z.object({
        variant_id: z.string(),
        available_quantity: z.number().int().min(0).nullish(),
        is_available: z.boolean(),
        lead_time_days: z.number().int().min(0).nullish(),
      }),
    ),
  }),
});

export const pricingPriceOverride = extensionPointRegistry.define({
  key: 'pricing.price_override',
  ownerModule: 'F12',
  description: 'Overrides the base price of listed variants (step 1 of the pricing pipeline).',
  multiplicity: 'exclusive',
  timeoutMs: 3_000,
  cacheTtlSeconds: 60,
  failureMode: 'configurable',
  requiredPermission: 'products:read',
  request: Data,
  response: z.object({
    prices: z.array(
      z.object({
        variant_id: z.string(),
        quantity: z.number().int().min(1),
        unit_amount: Decimal,
      }),
    ),
  }),
});

export const recommendationsProvider = extensionPointRegistry.define({
  key: 'recommendations.provider',
  ownerModule: 'F11',
  description: 'Supplies the items of a placement that uses the external strategy.',
  multiplicity: 'exclusive',
  timeoutMs: 2_000,
  cacheTtlSeconds: 300,
  failureMode: 'fail_open',
  requiredPermission: 'products:read',
  request: Data,
  response: z.object({
    items: z.array(
      z.object({
        product_id: z.string(),
        variant_id: z.string().nullish(),
        score: z.number().nullish(),
        reason: z.string().max(100).nullish(),
      }),
    ),
  }),
});

export const checkoutValidate = extensionPointRegistry.define({
  key: 'checkout.validate',
  ownerModule: 'F15',
  description: 'Custom rules checked before a checkout completes (fraud pre-check, restrictions).',
  multiplicity: 'chain',
  timeoutMs: 5_000,
  failureMode: 'configurable',
  requiredPermission: 'checkouts:read',
  request: Data,
  response: z.object({
    valid: z.boolean(),
    errors: z
      .array(
        z.object({
          code: z.string().max(64),
          field: z.string().max(200).nullish(),
          message: z.string().max(500).nullish(),
        }),
      )
      .optional(),
  }),
});

export const integrationInvoke = extensionPointRegistry.define({
  key: 'integration.invoke',
  ownerModule: 'F24',
  description: 'Calls a method of an app-based connector adapter.',
  multiplicity: 'exclusive',
  timeoutMs: 20_000,
  failureMode: 'owner_defined',
  requiredPermission: 'integrations:write',
  request: Data,
  response: z.record(z.string(), z.unknown()),
});

// -- Orders (F18 §9.10) -------------------------------------------------------------------------

/** F18 §8.15: the answer of the channel's risk app (`channel_order_settings.risk_app_id`). */
export const OrderRiskAssessmentSchema = z.object({
  level: z.enum(['low', 'medium', 'high']),
  score: z.number().min(0).max(100),
  signals: z
    .array(
      z.object({
        code: z.string().min(1).max(64),
        label: z.string().max(200),
        severity: z.enum(['info', 'low', 'medium', 'high']),
      }),
    )
    .max(50),
  recommendation: z.enum(['accept', 'review', 'cancel']),
});

export const orderAssessRisk = extensionPointRegistry.define({
  key: 'order.assess_risk',
  ownerModule: 'F18',
  description:
    'Assesses the fraud risk of a new order (async after creation); the order is put on hold for review when the level reaches the channel threshold or the app recommends a review.',
  multiplicity: 'exclusive',
  timeoutMs: 10_000,
  failureMode: 'fail_open',
  requiredPermission: 'orders:read',
  request: Data,
  response: OrderRiskAssessmentSchema,
});

// -- Reviews (F14) ------------------------------------------------------------------------------

/** F14 §8.13 step 4: what a moderation app thinks of a review. */
export const ReviewVerdictSchema = z.object({
  verdict: z.enum(['publish', 'hold', 'reject']),
  /** Shown to staff in the moderation queue. */
  reason: z.string().max(200).nullish(),
  scores: z.record(z.string().max(64), z.number()).nullish(),
});

export const reviewModerateByApp = extensionPointRegistry.define({
  key: 'review.moderate',
  ownerModule: 'F14',
  description:
    'Moderates a submitted or edited review after the built-in filters. The strictest answer of the installed apps wins; an app that fails holds the review for staff.',
  multiplicity: 'chain',
  timeoutMs: 5000,
  failureMode: 'owner_defined',
  requiredPermission: 'reviews:read',
  request: z.object({
    review: z.object({
      id: z.string(),
      product_id: z.string(),
      rating: z.number().int(),
      title: z.string().nullable(),
      body: z.string().nullable(),
      locale: z.string(),
      media: z.array(z.object({ url: z.string(), kind: z.string() })),
    }),
    auto_moderation: Data,
  }),
  response: ReviewVerdictSchema,
});

// -- Invoices (F18) -----------------------------------------------------------------------------

/** F18 §9.10: the invoice app issues a document (`status = pending`: it calls `order_invoice.update` later). */
export const invoiceGenerate = extensionPointRegistry.define({
  key: 'invoice.generate',
  ownerModule: 'F18',
  description:
    'Issues an invoice, proforma or credit note of an order in a channel whose invoice provider is an app.',
  multiplicity: 'exclusive',
  timeoutMs: 20_000,
  failureMode: 'fail_closed',
  requiredPermission: 'orders:read',
  request: z
    .object({
      kind: z.enum(['invoice', 'credit_note', 'proforma']),
      invoice_id: z.string(),
      order: Data,
      content: Data,
      corrects_invoice: z.object({ number: z.string(), issued_on: z.string() }).nullish(),
      refund: Data.nullish(),
    })
    .loose(),
  response: z.object({
    status: z.enum(['issued', 'pending']),
    number: z.string().min(1).max(64).nullish(),
    pdf_url: z.url().max(2000).nullish(),
    pdf_base64: z.string().nullish(),
    external_id: z.string().max(200).nullish(),
    external_url: z.url().max(2000).nullish(),
  }),
  validate: (_request, response) =>
    response.status === 'issued' && !response.number ? 'issued_without_number' : null,
});
