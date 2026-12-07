// F10 §8.4, §8.6, §9.9 checkout reservations (slice F10.6). These are the internal service contract
// F15 calls in-process; they are also Admin operations, for apps that implement their own checkout
// (§9.9). Until F15 exists the caller describes the checkout in the input (whether it is signed in
// and has an email). Handlers: apps/api/src/inventory.
import { z } from 'zod';
import { AvailabilityDestinationSchema } from './inventory-availability.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);
const Timestamp = z.iso.datetime();
const Quantity = z.number().int().min(1).max(1_000_000);

export const MAX_CHECKOUT_LINES = 500;
export const MAX_ORDER_LINES = 1000;

// ---------------------------------------------------------------------------------------------
// Reservations (F10.6, §8.4, §8.6)

export const CheckoutLineInputSchema = z.object({
  /** `chl_…` */
  line_id: Reference,
  variant_id: Reference,
  quantity: Quantity,
  /** A bundle component line names its bundle line; bundle lines themselves are not reserved (BR-F10-54). */
  parent_line_id: Reference.optional(),
});

const CheckoutContext = {
  /** `chk_…` */
  checkout_id: Reference,
  channel_id: Reference,
  /** The shipping address; decides the fulfillable warehouses (§8.2). */
  destination: AvailabilityDestinationSchema.optional(),
  /** Click & collect: the pickup warehouse instead of a destination. */
  pickup_warehouse_id: Reference.optional(),
  /** The checkout belongs to a signed-in customer (BR-F10-22, BR-F10-27). */
  authenticated: z.boolean().optional(),
  /** The checkout has an email: only then guests reserve (01 §7). */
  has_email: z.boolean().optional(),
  lines: z.array(CheckoutLineInputSchema).max(MAX_CHECKOUT_LINES),
};

export const STOCK_PROBLEM_CODES = [
  'INSUFFICIENT_STOCK',
  'PREORDER_LIMIT_REACHED',
  'NOT_DELIVERABLE',
] as const;

/** A checkout line problem (F15 maps it 1:1, BR-F10-24). */
export const StockProblemSchema = z.object({
  code: z.enum(STOCK_PROBLEM_CODES),
  variant_id: z.string(),
  /** Units the lines of this variant ask for (bundle components summed, §8.4 step 1). */
  required: z.number().int(),
  /** Units this checkout can have. */
  available: z.number().int(),
  line_ids: z.array(z.string()),
});
export type StockProblem = z.infer<typeof StockProblemSchema>;

export const ReservationSchema = z.object({
  line_id: z.string(),
  variant_id: z.string(),
  warehouse_id: z.string(),
  stock_id: z.string(),
  quantity: z.number().int(),
  quantity_backordered: z.number().int(),
  expires_at: Timestamp,
});
export type Reservation = z.infer<typeof ReservationSchema>;

export const inventoryCheckLines = registry.define({
  name: 'inventory.check_lines',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check checkout lines against stock',
  summary:
    'Read-only §8.4 check of checkout lines: demand is summed per variant (bundle components included, bundle lines skipped) and compared with what the channel can sell to this checkout (its own reservations do not count against it). Returns one problem per variant that falls short: INSUFFICIENT_STOCK, PREORDER_LIMIT_REACHED or NOT_DELIVERABLE (no warehouse serves the destination). `checkout_id` is optional here.',
  input: z.object({ ...CheckoutContext, checkout_id: Reference.optional() }),
  output: z.object({ problems: z.array(StockProblemSchema) }),
  permissions: ['inventory:read'],
  http: { method: 'POST', path: '/inventory/check-lines' },
});

export const inventoryReserveCheckout = registry.define({
  name: 'inventory.reserve_checkout',
  surface: 'admin',
  kind: 'action',
  title: 'Reserve stock for a checkout',
  summary:
    'Idempotent re-sync of the reservations of a checkout with its lines (§8.4): keeps existing placements, adds and removes holds, places the rest by the channel allocation strategy and then within backorder headroom, and refreshes the expiry of all to now + TTL. Only when the channel reserves for this kind of checkout (guest with email or signed-in customer); otherwise it only checks. Lines that cannot be fully reserved come back as problems (never an error). Never oversells: concurrent calls serialize on the stock rows.',
  input: z.object(CheckoutContext),
  output: z.object({
    problems: z.array(StockProblemSchema),
    /** Null when the checkout holds no reservation. */
    reservation_expires_at: Timestamp.nullable(),
    reservations: z.array(ReservationSchema),
  }),
  permissions: ['checkouts:write'],
  idempotent: true,
  http: { method: 'POST', path: '/inventory/reserve-checkout' },
});

export const inventoryRefreshReservations = registry.define({
  name: 'inventory.refresh_reservations',
  surface: 'admin',
  kind: 'action',
  title: 'Refresh the reservations of a checkout',
  summary:
    'Extends the active reservations of a checkout by their TTL (checkout activity, BR-F10-22). Expired reservations are not revived; the next `inventory.reserve_checkout` re-syncs them.',
  input: z.object({ checkout_id: Reference }),
  output: z.object({ expires_at: Timestamp.nullable() }),
  permissions: ['checkouts:write'],
  idempotent: true,
  http: { method: 'POST', path: '/inventory/refresh-reservations' },
});

export const inventoryReleaseCheckout = registry.define({
  name: 'inventory.release_checkout',
  surface: 'admin',
  kind: 'action',
  title: 'Release the reservations of a checkout',
  summary:
    'Deletes every reservation of a checkout and gives the units back (§8.6): checkout deleted, expired or merged.',
  input: z.object({ checkout_id: Reference }),
  output: z.object({ released: z.number().int() }),
  permissions: ['checkouts:write'],
  idempotent: true,
  http: { method: 'POST', path: '/inventory/release-checkout' },
});
