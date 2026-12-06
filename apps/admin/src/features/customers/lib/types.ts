import type { Customer } from '@commerce/contracts';
import type { ListRow } from '../../../shared/list';

export type CustomerRow = Customer & ListRow;

/** Name for display: "First Last", else the part of the email before the `@`. */
export function customerName(customer: Pick<Customer, 'first_name' | 'last_name' | 'email'>) {
  const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim();
  return name === '' ? (customer.email.split('@')[0] ?? customer.email) : name;
}
