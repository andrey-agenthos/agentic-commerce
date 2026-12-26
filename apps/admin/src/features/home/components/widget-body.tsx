import type { HomeWidgetKey } from '@commerce/contracts';
import type { ComponentType } from 'react';
import {
  DeliveryExceptions,
  OrdersToCapture,
  OrdersToFulfill,
  ReturnsToProcess,
  ReviewsPending,
} from './count-widgets';
import {
  AbandonedCheckouts,
  IncomingTransfers,
  LowStock,
  LoyaltyOverviewCard,
  OpenStocktakes,
  QuickActions,
} from './list-widgets';
import type { WidgetProps } from './widget-parts';

const BODIES: Record<HomeWidgetKey, ComponentType<WidgetProps>> = {
  orders_to_fulfill: OrdersToFulfill,
  orders_to_capture: OrdersToCapture,
  returns_to_process: ReturnsToProcess,
  delivery_exceptions: DeliveryExceptions,
  low_stock: LowStock,
  incoming_transfers: IncomingTransfers,
  open_stocktakes: OpenStocktakes,
  abandoned_checkouts: AbandonedCheckouts,
  reviews_pending: ReviewsPending,
  loyalty_overview: LoyaltyOverviewCard,
  quick_actions: QuickActions,
};

/** The content of a card by its key in the catalog (F25 §8.7.1). */
export function WidgetBody({ widgetKey, ...props }: WidgetProps & { widgetKey: HomeWidgetKey }) {
  const Body = BODIES[widgetKey];
  return <Body {...props} />;
}
