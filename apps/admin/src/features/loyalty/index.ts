// The public surface of the loyalty feature (FE-02).
export { LoyaltyPage } from './pages/loyalty-page';
export { LoyaltySetupPage } from './pages/setup-wizard-page';
export { LoyaltyMemberPage } from './pages/member-page';
export { loyaltyMemberQuery } from './api/queries';
export { loyaltyMessages } from './lib/messages';
export { loyaltySearchSchema, setupSearchSchema } from './lib/search';
// The rule editor model, exported for its tests.
export { draftFromRule, ruleBody } from './lib/rule-draft';
