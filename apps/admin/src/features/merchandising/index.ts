// The public surface of the merchandising feature (FE-02).
export { RelationsPage } from './pages/relations-page';
export { RulesPage } from './pages/rules-page';
export { RuleCreatePage, RuleEditPage } from './pages/rule-editor-page';
export { merchandisingMessages } from './lib/messages';
export { ruleMessages } from './lib/rule-messages';
export { relationsSearchSchema, ruleNewSearchSchema, rulesSearchSchema } from './lib/rule-search';
export { ruleQuery } from './api/rule-queries';
export { PlacementsPage } from './pages/placements-page';
export { PlacementCreatePage, PlacementEditPage } from './pages/placement-editor-page';
export { placementMessages } from './lib/placement-messages';
export { placementNewSearchSchema, placementsSearchSchema } from './lib/placement-search';
export { placementQuery } from './api/placement-queries';
// The builder model, exported for its tests.
export {
  draftIssues,
  draftToBody,
  emptyCondition,
  emptyRuleDraft,
  type RuleDraft,
} from './lib/rule-form';
export { categoryMapRules, cellKey, draftFromTemplate } from './lib/rule-templates';
export {
  draftFromPlacement,
  draftIssues as placementDraftIssues,
  draftToBody as placementDraftToBody,
  draftToPreview,
  emptyPlacementDraft,
  type PlacementDraft,
} from './lib/placement-form';
export { MerchandisingOverviewPage } from './pages/overview-page';
export { overviewMessages } from './lib/overview-messages';
export { MerchandisingSettingsPage, settingsPatch } from './pages/settings-page';
export { settingsMessages } from './lib/settings-messages';
export { SuggestionsPage } from './pages/suggestions-page';
export { suggestionMessages } from './lib/suggestion-messages';
export { suggestionFilter, suggestionsSearchSchema } from './lib/suggestion-search';
export { BundleOfferButton } from './components/bundle-offer-button';
export { BundleCard } from './components/bundle-card';
export { usePriceManaged } from './api/bundle-queries';
export { bundleMargin } from './lib/bundle-form';
export { bundleMessages } from './lib/bundle-messages';
