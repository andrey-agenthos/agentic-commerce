import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  resolveList,
  type Customer,
  type CustomerAddress,
  type customerAddressCreate,
  type customerAddressDelete,
  type customerAddressList,
  type customerAddressSetDefault,
  type customerAddressUpdate,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { cleanAddress, insertAddress } from './address-core.js';
import { refreshMemberships } from './groups.js';
import {
  actorColumns,
  assertEditable,
  findCustomer,
  recordTimeline,
  uniqueViolation,
} from './lookup.js';
import type { CustomerDependencies } from './ports.js';
import { adr, customerSnapshot, presentAddress, presentCustomers } from './present.js';
import { addressHash, type AddressFields } from './rules.js';

// F14 §9.3 addresses (slice F14.1): list, create (with duplicate detection), update, delete,
// default pointers.

type AddressRow = schema.CustomerAddressRow;
type UpdateInput = Parameters<OperationHandler<typeof customerAddressUpdate>>[0];

const ADDRESS_FIELDS = [
  'label',
  'first_name',
  'last_name',
  'company_name',
  'street_address_1',
  'street_address_2',
  'city',
  'city_area',
  'postal_code',
  'country',
  'country_area',
  'phone',
  'vat_id',
] as const;

async function findAddress(
  environmentId: string,
  ref: string,
  options: { lock?: boolean } = {},
): Promise<AddressRow> {
  const id = decodePublicId('adr', ref);
  if (id === undefined) throw notFound('id');
  const query = db
    .select()
    .from(schema.customerAddress)
    .where(
      and(
        eq(schema.customerAddress.environment_id, environmentId),
        eq(schema.customerAddress.id, id),
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

async function customerOfAddress(environmentId: string, address: AddressRow) {
  return findCustomer(environmentId, `cus_${encodeId(address.customer_id)}`, { lock: true });
}
import { encodeBase62 } from '@commerce/contracts';
const encodeId = (uuid: string) => encodeBase62(uuid);

const defaultsOf = (customer: schema.CustomerRow) => ({
  billing: customer.default_billing_address_id,
  shipping: customer.default_shipping_address_id,
});

export function addressHandlers(deps: CustomerDependencies) {
  function eventPayload(row: AddressRow, customer: schema.CustomerRow): CustomerAddress {
    return presentAddress(row, defaultsOf(customer));
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.customer_id, {
        field: 'customer_id',
      });
      resolveList(input, { sortable: ['created_at'] });
      const rows = await db
        .select()
        .from(schema.customerAddress)
        .where(
          and(
            eq(schema.customerAddress.environment_id, environment.id),
            eq(schema.customerAddress.customer_id, customer.id),
          ),
        )
        .orderBy(schema.customerAddress.created_at, schema.customerAddress.id);
      const defaults = defaultsOf(customer);
      const rank = (row: AddressRow) =>
        defaults.shipping === row.id ? 0 : defaults.billing === row.id ? 1 : 2;
      rows.sort((a, b) => rank(a) - rank(b));
      return {
        items: rows.map((row) => presentAddress(row, defaults)),
        page_info: {
          has_next_page: false,
          has_previous_page: false,
          start_cursor: null,
          end_cursor: null,
        },
      };
    }) satisfies OperationHandler<typeof customerAddressList>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.customer_id, {
        lock: true,
        field: 'customer_id',
      });
      assertEditable(customer);
      const clean = await cleanAddress(input, deps.references);
      const { row, duplicate } = await insertAddress(environment.id, customer.id, clean, context);
      let current = customer;
      if (input.set_default_billing || input.set_default_shipping) {
        const [updated] = await db
          .update(schema.customer)
          .set({
            ...(input.set_default_billing ? { default_billing_address_id: row.id } : {}),
            ...(input.set_default_shipping ? { default_shipping_address_id: row.id } : {}),
            version: sql`${schema.customer.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.customer.id, customer.id))
          .returning();
        if (updated) current = updated;
        await recordTimeline(environment.id, customer.id, 'default_address_changed', context, {
          data: { address_id: row.id },
        });
      }
      if (!duplicate) {
        await recordTimeline(environment.id, customer.id, 'address_added', context, {
          data: { address_id: row.id },
        });
        await writeAudit(deps.audit, context, {
          operation: 'customer.address_create',
          action: 'create',
          resource: {
            type: 'customer_address',
            id: row.id,
            display: `${row.street_address_1}, ${row.city}`,
            parent: { type: 'customer', id: customer.id },
          },
          after: row,
        });
        await emit(context, 'customer.address.created', row.id, eventPayload(row, current));
      }
      return presentAddress(row, defaultsOf(current));
    }) satisfies OperationHandler<typeof customerAddressCreate>,

    update: (async (input: UpdateInput, context: OperationContext) => {
      const environment = environmentOf(context);
      const current = await findAddress(environment.id, input.id, { lock: true });
      const customer = await customerOfAddress(environment.id, current);
      assertEditable(customer);
      assertExpectedVersion(current.version, input.expected_version);
      const merged = {
        ...Object.fromEntries(ADDRESS_FIELDS.map((key) => [key, current[key]])),
        ...Object.fromEntries(
          ADDRESS_FIELDS.flatMap((key) => (input[key] === undefined ? [] : [[key, input[key]]])),
        ),
      } as Parameters<typeof cleanAddress>[0];
      const clean = await cleanAddress(merged, deps.references);
      let updated: AddressRow | undefined;
      try {
        [updated] = await db
          .update(schema.customerAddress)
          .set({
            ...clean,
            address_hash: addressHash(clean as AddressFields),
            validation_status: 'unvalidated',
            version: sql`${schema.customerAddress.version} + 1`,
            updated_by_type: context.principal.actor.type,
            updated_by_id: context.principal.actor.id,
          })
          .where(eq(schema.customerAddress.id, current.id))
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'street_address_1');
      }
      if (!updated) throw notFound('id');
      await recordTimeline(environment.id, customer.id, 'address_updated', context, {
        data: { address_id: current.id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.address_update',
        action: 'update',
        resource: {
          type: 'customer_address',
          id: current.id,
          parent: { type: 'customer', id: customer.id },
        },
        before: current,
        after: updated,
      });
      await emit(context, 'customer.address.updated', current.id, eventPayload(updated, customer));
      return presentAddress(updated, defaultsOf(customer));
    }) satisfies OperationHandler<typeof customerAddressUpdate>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findAddress(environment.id, input.id, { lock: true });
      const customer = await customerOfAddress(environment.id, current);
      assertEditable(customer);
      const payload = eventPayload(current, customer);
      // BR-F14-03: a default pointer to the deleted address is cleared.
      const clears = {
        ...(customer.default_billing_address_id === current.id
          ? { default_billing_address_id: null }
          : {}),
        ...(customer.default_shipping_address_id === current.id
          ? { default_shipping_address_id: null }
          : {}),
      };
      if (Object.keys(clears).length > 0) {
        await db
          .update(schema.customer)
          .set({
            ...clears,
            version: sql`${schema.customer.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.customer.id, customer.id));
      }
      await db.delete(schema.customerAddress).where(eq(schema.customerAddress.id, current.id));
      await recordTimeline(environment.id, customer.id, 'address_removed', context, {
        data: { address_id: current.id },
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.address_delete',
        action: 'delete',
        resource: {
          type: 'customer_address',
          id: current.id,
          parent: { type: 'customer', id: customer.id },
        },
        before: current,
      });
      await emit(context, 'customer.address.deleted', current.id, payload);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof customerAddressDelete>,

    setDefault: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.customer_id, {
        lock: true,
        field: 'customer_id',
      });
      assertEditable(customer);
      const address = await findAddress(environment.id, input.address_id);
      if (address.customer_id !== customer.id) throw notFound('address_id');
      const column =
        input.type === 'billing' ? 'default_billing_address_id' : 'default_shipping_address_id';
      let result = customer;
      if (customer[column] !== address.id) {
        const [updated] = await db
          .update(schema.customer)
          .set({
            [column]: address.id,
            version: sql`${schema.customer.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.customer.id, customer.id))
          .returning();
        if (!updated) throw new ApiError({ code: 'INTERNAL' });
        result = updated;
        await recordTimeline(environment.id, customer.id, 'default_address_changed', context, {
          data: { address_id: address.id, type: input.type },
        });
        await writeAudit(deps.audit, context, {
          operation: 'customer.address_set_default',
          action: 'update',
          resource: { type: 'customer', id: customer.id, display: customer.email },
          before: customer,
          after: updated,
        });
        await emit(context, 'customer.updated', customer.id, await customerSnapshot(updated), {
          [column]: [customer[column] === null ? null : adr(customer[column]), adr(address.id)],
        });
        await refreshMemberships(context, [customer.id], deps.now());
      }
      const [out] = await presentCustomers([result]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerAddressSetDefault>,
  };
}

export type AddressHandlers = ReturnType<typeof addressHandlers>;
