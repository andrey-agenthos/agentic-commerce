import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import {
  ExchangeRatesPage,
  exchangeRateMessages,
  exchangeRateSettingsQuery,
  exchangeRatesQuery,
} from '../features/exchange-rates';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/exchange-rates')({
  validateSearch: z.object({ tab: z.enum(['rates', 'settings']).catch('rates') }),
  staticData: { title: exchangeRateMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'settings:read', exchangeRateMessages.title),
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.query(exchangeRateSettingsQuery(context.api, context.environmentId)),
      context.queryClient.query(exchangeRatesQuery(context.api, context.environmentId)),
    ]);
  },
  component: ExchangeRatesPage,
});
