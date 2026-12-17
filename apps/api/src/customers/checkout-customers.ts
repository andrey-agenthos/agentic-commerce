import { ApiError } from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';
import type {
  CheckoutAccountAddress,
  CheckoutCustomer,
  CheckoutCustomers,
} from '../checkout/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { insertAddress } from './address-core.js';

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

  async saveAddresses(
    customerId: string,
    addresses: { shipping: schema.CheckoutAddress | null; billing: schema.CheckoutAddress | null },
    context: OperationContext,
  ): Promise<void> {
    const [customer] = await db
      .select({
        environmentId: schema.customer.environment_id,
        shipping: schema.customer.default_shipping_address_id,
        billing: schema.customer.default_billing_address_id,
      })
      .from(schema.customer)
      .where(eq(schema.customer.id, customerId))
      .limit(1);
    if (!customer) return;
    const defaults: { default_shipping_address_id?: string; default_billing_address_id?: string } =
      {};
    for (const kind of ['shipping', 'billing'] as const) {
      const address = addresses[kind];
      const street = address?.street_address_1?.trim() ?? '';
      const city = address?.city?.trim() ?? '';
      if (!address || address.is_partial || street === '' || city === '') continue;
      let saved: schema.CustomerAddressRow;
      try {
        ({ row: saved } = await insertAddress(
          customer.environmentId,
          customerId,
          {
            label: null,
            first_name: address.first_name,
            last_name: address.last_name,
            company_name: address.company_name,
            street_address_1: street,
            street_address_2: address.street_address_2,
            city,
            city_area: address.city_area,
            postal_code: address.postal_code,
            country: address.country,
            country_area: address.country_area,
            phone: address.phone,
            vat_id: address.vat_id,
          },
          context,
        ));
      } catch (error) {
        // ADDRESS_LIMIT_REACHED: the order is placed all the same.
        if (error instanceof ApiError) continue;
        throw error;
      }
      if (customer[kind] === null && defaults[`default_${kind}_address_id`] === undefined) {
        defaults[`default_${kind}_address_id`] = saved.id;
      }
    }
    if (Object.keys(defaults).length > 0) {
      await db.update(schema.customer).set(defaults).where(eq(schema.customer.id, customerId));
    }
  }
}
