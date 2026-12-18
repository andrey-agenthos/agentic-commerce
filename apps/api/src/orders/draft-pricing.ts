import type { DeliveryOption } from '@commerce/contracts';
import {
  calculateDocument,
  documentContext,
  shippableLines,
  type DocumentResult,
  type PricingDocument,
} from '../checkout/pricing/document.js';
import { resolveCheckoutDependencies, type CheckoutDependencies } from '../checkout/ports.js';
import type { DraftPricing } from './ports.js';

// F15.15 `pricing.calculate_document` over F15's own adapters (F12 price lists, F13 engine, F17
// delivery, F12 taxes), as F18 draft orders and order edits use it (§8.6, §8.7).

export class F15DraftPricing implements DraftPricing {
  #deps: CheckoutDependencies | undefined;

  get #checkout(): CheckoutDependencies {
    this.#deps ??= resolveCheckoutDependencies();
    return this.#deps;
  }

  calculate(document: PricingDocument): Promise<DocumentResult> {
    return calculateDocument(this.#checkout, document);
  }

  /** F17 options for the document's address, shippable lines and discounted subtotal. */
  async deliveryOptions(
    document: PricingDocument,
    result: DocumentResult,
  ): Promise<DeliveryOption[]> {
    const subtotal = result.lines.reduce((total, line) => total + line.amount, 0n);
    const listed = await this.#checkout.delivery.list(documentContext(document), {
      lines: shippableLines(result.lines, document),
      subtotal,
    });
    return listed.options;
  }
}
