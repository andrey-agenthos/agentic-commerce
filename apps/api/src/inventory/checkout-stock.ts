import { db, eq, schema } from '@commerce/db';
import type { CheckoutStock, CheckoutStockFacts } from '../checkout/ports.js';
import { resolveInventoryDependencies, type InventoryDependencies } from './ports.js';
import { reservationService } from './reservations.js';

// F10's adapter of the F15 checkout (F15.7, F15 §8.5, F10 §9.9): the pricing pipeline re-syncs
// the checkout's reservations on every recalculation (`reserve_checkout`, idempotent), reads and
// touches extend them (`refresh_reservations`) and an expired or merged checkout gives them back
// (`release_checkout`). F10 decides whether the channel reserves for guests and signed-in
// shoppers; a checkout without email or customer is only checked (01 §7).

export class F10CheckoutStock implements CheckoutStock {
  readonly #service: ReturnType<typeof reservationService>;

  constructor(
    deps: Pick<
      InventoryDependencies,
      'zones' | 'bundles' | 'commitments'
    > = resolveInventoryDependencies(),
  ) {
    this.#service = reservationService(deps);
  }

  async reserve(facts: CheckoutStockFacts) {
    const outcome = await this.#service.reserveCheckout({
      checkoutId: facts.checkoutId,
      channelId: facts.channelId,
      destination: facts.destination ?? undefined,
      pickupWarehouseId: facts.pickupWarehouseId ?? undefined,
      authenticated: facts.authenticated,
      hasEmail: facts.hasEmail,
      lines: facts.lines.map((line) => ({
        lineId: line.lineId,
        variantId: line.variantId,
        quantity: line.quantity,
        parentLineId: line.parentLineId ?? undefined,
      })),
    });
    return {
      expiresAt: outcome.expiresAt,
      problems: outcome.problems.map((problem) => ({
        code: problem.code,
        variantId: problem.variantId,
        required: problem.required,
        available: problem.available,
        lineIds: problem.lineIds,
      })),
    };
  }

  refresh(checkoutId: string): Promise<Date | null> {
    return this.#service.refreshReservations(checkoutId);
  }

  async release(checkoutId: string): Promise<void> {
    await this.#service.releaseCheckout(checkoutId);
  }

  async holdsStock(checkoutId: string): Promise<boolean> {
    const [row] = await db
      .select({ id: schema.stockReservation.id })
      .from(schema.stockReservation)
      .where(eq(schema.stockReservation.checkout_id, checkoutId))
      .limit(1);
    return row !== undefined;
  }
}
