import type { HomeQuickAction } from '@commerce/contracts';

/** Where a quick action leads and who may use it. */
export const QUICK_ACTIONS: Record<HomeQuickAction, { path: string; permission: string }> = {
  create_product: { path: '/products/new', permission: 'products:write' },
  create_draft_order: { path: '/draft-orders/new', permission: 'draft_orders:write' },
  create_promotion: { path: '/promotions/new', permission: 'discounts:write' },
  create_customer: { path: '/customers/new', permission: 'customers:write' },
  adjust_stock: { path: '/inventory/adjust', permission: 'inventory:adjust' },
};
