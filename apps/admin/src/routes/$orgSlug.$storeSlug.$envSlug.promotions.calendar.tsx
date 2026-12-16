import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  PromotionsCalendarPage,
  builderMessages,
  promotionCalendarQuery,
  promotionCalendarSearchSchema,
} from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/promotions/calendar')({
  validateSearch: promotionCalendarSearchSchema,
  staticData: { title: builderMessages.calendar.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'discounts:read', builderMessages.calendar.title),
  loader: ({ context }) =>
    context.queryClient.query(promotionCalendarQuery(context.api, context.environmentId)),
  component: PromotionsCalendarPage,
});
