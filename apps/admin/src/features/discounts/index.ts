// The public surface of the discounts feature (FE-02).
export { PromotionsPage } from './pages/promotions-page';
export { PromotionPage } from './pages/promotion-page';
export { PromotionCreatePage } from './pages/promotion-create-page';
export { PromotionsCalendarPage } from './pages/promotions-calendar-page';
export { VouchersPage } from './pages/vouchers-page';
export { VoucherPage } from './pages/voucher-page';
export { VoucherCreatePage } from './pages/voucher-create-page';
export { SimulatorPage } from './pages/simulator-page';
export { simulatorMessages } from './lib/simulator-messages';
export { DiscountSettingsPage } from './pages/discount-settings-page';
export { discountSettingsQuery, promotionCalendarQuery, promotionQuery } from './api/queries';
export { discountsMessages, discountSettingsMessages } from './lib/messages';
export { voucherMessages } from './lib/voucher-messages';
export { voucherQuery } from './api/voucher-queries';
export { builderMessages } from './lib/builder-messages';
// The F13 catalogue condition builder, shared with the F11 relation rule builder (§12.4 step 3).
export { PredicateBuilder, type ChannelRef } from './components/predicate-builder';
export {
  promotionCalendarSearchSchema,
  promotionCreateSearchSchema,
  simulatorSearchSchema,
  voucherCreateSearchSchema,
  voucherSearchSchema,
} from './lib/search-schemas';
// The builder model, exported for its tests.
export {
  TEMPLATES,
  draftFromPromotion,
  draftFromTemplate,
  draftToPayload,
  emptyDraft,
  readinessIssues,
} from './lib/builder';
export { emptyForm, formProblems, normalizeCode, toSimulateInput } from './lib/simulator';
export { barsOf, periodOf, shiftPeriod } from './lib/calendar';
export {
  ALL_PRODUCTS,
  appendAt,
  builderCanShow,
  replaceAt,
  simplify,
  toggleGroupOp,
} from './lib/predicate';
// The voucher form model, exported for its tests.
export {
  draftFromVoucher,
  generationPreview,
  parseCsvPreview,
  presetDraft,
  voucherCreatePayload,
  voucherDraftToPayload,
} from './lib/voucher-form';
