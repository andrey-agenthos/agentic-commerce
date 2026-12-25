// The public surface of the search settings feature (F22 §12.8–§12.14, slice F22.25).
export { SearchSettingsPage } from './pages/search-settings-page';
export { SearchAnalyticsPage } from './pages/search-analytics-page';
export { searchAnalyticsMessages } from './lib/analytics-messages';
export { searchAnalyticsSearchSchema } from './lib/analytics-search';
export { NewRulePage, RulePage } from './pages/rule-editor-page';
export { searchMessages } from './lib/messages';
export { searchSettingsSearchSchema } from './lib/search-schema';
export { ruleQuery, searchSettingsQuery } from './api/queries';
export { parseSynonymLines } from './pages/synonyms-tab';
export { toDraftRule, toRulePayload, ruleValues } from './lib/rule-form';
export { CategoryFacetEditor } from './pages/facets-tab';
export { useCreateEntity } from './components/create-entity';
