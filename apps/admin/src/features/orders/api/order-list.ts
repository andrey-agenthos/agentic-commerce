import { defineOperation, listInput, listOutput } from '@commerce/contracts';
import { z } from 'zod';

/**
 * STUB (91 rule 3): `order.list` is built by F18. Until then the list framework is proven
 * against this interface of F25 8.3; F18 deletes this file and the feature imports the registered
 * operation from `@commerce/contracts`.
 */
const Money = z.object({ amount: z.string(), currency: z.string().length(3) });

export const OrderListItemSchema = z.object({
  id: z.string(),
  number: z.string(),
  created_at: z.string(),
  customer: z.object({ name: z.string().nullable(), email: z.string() }).nullable(),
  channel: z.object({ code: z.string(), color: z.string() }),
  total: Money,
  charge_status: z.string(),
  fulfillment_status: z.string(),
  tags: z.array(z.string()),
  metadata: z.record(z.string(), z.string()).default({}),
  version: z.number().int(),
});
export type OrderListItem = z.infer<typeof OrderListItemSchema>;

export const orderListStub = defineOperation({
  name: 'order.list',
  surface: 'admin',
  kind: 'list',
  title: 'List orders',
  summary: 'Lists the orders of the environment (stub until F18).',
  input: listInput({
    status: z.string().optional(),
  }),
  output: listOutput(OrderListItemSchema),
  permissions: ['orders:read'],
  channelScoped: true,
});
