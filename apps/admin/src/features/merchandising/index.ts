// The public surface of the merchandising feature (FE-02).
export { RelationsPage } from './pages/relations-page';
export { RulesPage } from './pages/rules-page';
export { RuleCreatePage, RuleEditPage } from './pages/rule-editor-page';
export { merchandisingMessages } from './lib/messages';
export { ruleMessages } from './lib/rule-messages';
export { rulesSearchSchema } from './lib/rule-search';
export { ruleQuery } from './api/rule-queries';
// The builder model, exported for its tests.
export {
  draftIssues,
  draftToBody,
  emptyCondition,
  emptyRuleDraft,
  type RuleDraft,
} from './lib/rule-form';
