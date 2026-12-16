import { and, db, eq, schema } from '@commerce/db';
import type {
  CheckoutAccountAddress,
  CheckoutCustomer,
  CheckoutCustomers,
} from '../checkout/ports.js';

// F14's read model for F15 (F15 §2.1): a customer's status, email and default addresses, and one
// address of their book. Checkout reads customers only through this port (`checkout/ports.ts`).

export class DbCheckoutCustomers implements CheckoutCustomers {
  async customer(customerId: string): Promise<CheckoutCustomer | null> {
    const [row] = await db
      .select({
        id: schema.customer.id,
        status: schema.customer.status,
        email: schema.customer.email,
        defaultShippingAddressId: schema.customer.default_shipping_address_id,
        defaultBillingAddressId: schema.customer.default_billing_address_id,
      })
      .from(schema.customer)
      .where(eq(schema.customer.id, customerId))
      .limit(1);
    return row ?? null;
  }

  async address(customerId: string, addressId: string): Promise<CheckoutAccountAddress | null> {
    const [row] = await db
      .select({
        id: schema.customerAddress.id,
        first_name: schema.customerAddress.first_name,
        last_name: schema.customerAddress.last_name,
        company_name: schema.customerAddress.company_name,
        street_address_1: schema.customerAddress.street_address_1,
        street_address_2: schema.customerAddress.street_address_2,
        city: schema.customerAddress.city,
        city_area: schema.customerAddress.city_area,
        postal_code: schema.customerAddress.postal_code,
        country: schema.customerAddress.country,
        country_area: schema.customerAddress.country_area,
        phone: schema.customerAddress.phone,
        vat_id: schema.customerAddress.vat_id,
      })
      .from(schema.customerAddress)
      .where(
        and(
          eq(schema.customerAddress.id, addressId),
          eq(schema.customerAddress.customer_id, customerId),
        ),
      )
      .limit(1);
    return row ?? null;
  }
}
