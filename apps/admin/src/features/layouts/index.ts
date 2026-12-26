// The public surface of the layouts feature (FE-02): F27.8 storefronts, F27.9 layouts.
export { LayoutPage } from './pages/layout-page';
export { LayoutsPage } from './pages/layouts-page';
export { StorefrontsPage } from './pages/storefronts-page';
export {
  allowedActionsQuery,
  layoutQuery,
  layoutTargetsQuery,
  storefrontsQuery,
} from './api/queries';
export { layoutSearchSchema, layoutsSearchSchema } from './lib/search';
export { layoutsMessages, storefrontsMessages } from './lib/messages';
export { applyEdits, placeOf, withEdit, type LayoutDocument } from './lib/draft';
