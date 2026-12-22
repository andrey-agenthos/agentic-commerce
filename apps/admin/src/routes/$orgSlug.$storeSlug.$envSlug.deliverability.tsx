import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import {
  DELIVERABILITY_RANGES,
  DeliverabilityPage,
  deliverabilityMessages,
} from '../features/deliverability';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/deliverability')({
  validateSearch: z.object({
    range: z.enum(DELIVERABILITY_RANGES).default('30d').catch('30d'),
  }),
  staticData: { title: deliverabilityMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'messages:read', deliverabilityMessages.title),
  component: DeliverabilityPage,
});
