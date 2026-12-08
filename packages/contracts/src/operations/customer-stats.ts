// F14 §8.3 customer stats and §8.4 RFM (slice F14.6): the staff recompute and the stats event.
// Stats are read from F18 orders through a port; handlers: apps/api/src/customers.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { CustomerSchema } from './customer.js';
import { registry } from './registry.js';

export const customerStatsRecompute = registry.define({
  name: 'customer.stats_recompute',
  surface: 'admin',
  kind: 'action',
  title: 'Recompute customer stats',
  summary:
    'Recomputes orders count, spend per currency, lifetime value, average order, first and last order and returns from the orders now. The stats also refresh on their own after order events and every night.',
  input: z.object({ id: z.string().min(1).max(300) }),
  output: CustomerSchema,
  permissions: ['customers:write'],
  idempotent: true,
});

const Money = z.object({ amount: z.string(), currency: z.string().nullable() });

export const customerStatsUpdated = eventRegistry.define({
  type: 'customer.stats_updated',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'The order stats of a customer changed (recompute after orders or by staff). The nightly RFM scores do not emit it.',
  data: z.object({
    customer_id: z.string(),
    orders_count: z.number().int(),
    ltv: Money,
    aov: Money,
    last_order_at: z.iso.datetime().nullable(),
    rfm: z.object({
      recency: z.number().int().nullable(),
      frequency: z.number().int().nullable(),
      monetary: z.number().int().nullable(),
      segment: z.string().nullable(),
    }),
  }),
  sample: {
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    orders_count: 3,
    ltv: { amount: '412.5000', currency: 'BAM' },
    aov: { amount: '137.5000', currency: 'BAM' },
    last_order_at: '2026-12-01T10:00:00.000Z',
    rfm: { recency: 5, frequency: 3, monetary: 4, segment: 'potential_loyalist' },
  },
  requiredPermission: 'customers:read',
});
