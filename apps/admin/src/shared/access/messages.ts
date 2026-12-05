import { defineMessage } from '../i18n';

export const accessMessages = {
  notInPlan: defineMessage({
    key: 'shell.access.not_in_plan',
    source: 'Not included in your plan.',
    description: 'Why an action is disabled when the plan lacks the feature but can be upgraded',
  }),
  readOnly: defineMessage({
    key: 'shell.access.read_only',
    source: 'You have read-only access.',
    description: 'Shown where an editable form became read-only for the user',
  }),
  emptyValue: defineMessage({
    key: 'shell.access.empty_value',
    source: '—',
    description: 'A read-only field that has no value',
  }),
} as const;
