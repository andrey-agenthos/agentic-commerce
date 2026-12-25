import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `merch.overview.${key}`, source });

/** F11 §12.9 overview. */
export const overviewMessages = {
  title: m('title', 'Merchandising'),
  activeRelations: m('active_relations', 'Related products'),
  activeRelationsHint: m('active_relations.hint', 'Active links shown on the storefront'),
  suggested: m('suggested', 'Suggestions to review'),
  suggestedHint: m('suggested.hint', 'From rules in review mode and co-purchase mining'),
  rules: m('rules', 'Relation rules'),
  rulesHint: m('rules.hint', '{active} of {total} active'),
  placements: m('placements', 'Placements'),
  placementsHint: m(
    'placements.hint',
    '{active} of {total} active · {experiments, plural, =0 {no experiments running} one {# experiment running} other {# experiments running}}',
  ),
  open: m('open', 'Open {name}'),
  jobs: m('jobs', 'Latest job runs'),
  jobsEmpty: m('jobs.empty', 'No jobs have run yet.'),
  allJobs: m('jobs.all', 'All job runs'),
  createRule: m('create_rule', 'Create rule'),
  createPlacement: m('create_placement', 'Create placement'),
  suggestionsLink: m('suggestions_link', 'Review suggestions'),
  relationsLink: m('relations_link', 'Edit related products'),
  health: {
    title: m('health', 'Coverage'),
    covered: m(
      'health.covered',
      '{share} of active products have at least {target} products that go with them ({count} of {total}).',
    ),
    none: m('health.none', 'No active products yet.'),
    unrelated: m('health.unrelated', 'Without related products'),
    unrelatedHint: m(
      'health.unrelated.hint',
      '{count, plural, =0 {Every active product has a related product.} one {# active product has none.} other {# active products have none. Best sellers first.}}',
    ),
    sold: m(
      'health.sold',
      '{count, plural, =0 {No sales in 30 days} one {# sold in 30 days} other {# sold in 30 days}}',
    ),
    add: m('health.add', 'Add related products'),
    addFor: m('health.add_for', 'Add related products to {name}'),
    opportunities: m('opportunities', 'Opportunities'),
    opportunity: m(
      'opportunities.item',
      'Buyers of {source} also take {target}, {lift} times more often than chance ({orders, plural, one {# order} other {# orders}}). Linked on {covered} of {products} products.',
    ),
    opportunitiesEmpty: m(
      'opportunities.empty',
      'No categories bought together that still need links.',
    ),
    createRule: m('opportunities.create_rule', 'Create rule'),
    createRuleFor: m('opportunities.create_rule_for', 'Create rule {source} → {target}'),
    smallStore: m(
      'health.small_store',
      'There are few orders to learn from yet ({count}). Link products with rules or by hand until there are about {needed}.',
    ),
  },
};
