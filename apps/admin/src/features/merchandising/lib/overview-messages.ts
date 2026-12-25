import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `merch.overview.${key}`, source });

/** F11 §12.9 overview (light version). */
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
};
