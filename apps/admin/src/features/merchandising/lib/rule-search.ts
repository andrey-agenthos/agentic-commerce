import {
  MERCHANDISING_JOB_STATUS_VALUES,
  RELATION_RULE_STATUS_VALUES,
  RELATION_RULE_TEMPLATE_VALUES,
  RELATION_TYPE_VALUES,
} from '@commerce/contracts';
import { z } from 'zod';

export const RULE_TABS = ['rules', 'jobs'] as const;
export type RuleTab = (typeof RULE_TABS)[number];

/** `/merchandising/rules`: the tab, the list filters and the open job live in the URL (05 §2). */
export const rulesSearchSchema = z.object({
  tab: z.enum(RULE_TABS).optional().catch(undefined),
  status: z.enum(RELATION_RULE_STATUS_VALUES).optional().catch(undefined),
  type: z.enum(RELATION_TYPE_VALUES).optional().catch(undefined),
  template: z.enum(RELATION_RULE_TEMPLATE_VALUES).optional().catch(undefined),
  job_status: z.enum(MERCHANDISING_JOB_STATUS_VALUES).optional().catch(undefined),
  /** Jobs of one rule ("View runs"). */
  rule: z.string().max(100).optional().catch(undefined),
  /** The job open in the panel. */
  job: z.string().max(100).optional().catch(undefined),
});
export type RulesSearch = z.infer<typeof rulesSearchSchema>;

export type RuleFilters = Pick<RulesSearch, 'status' | 'type' | 'template'>;
export type JobFilters = { status?: RulesSearch['job_status']; rule?: string | undefined };

/** `/merchandising/relations`: the product to open, when a link names one. */
export const relationsSearchSchema = z.object({
  product: z.string().max(100).optional().catch(undefined),
});

/** `/merchandising/rules/new`: the template the builder starts from. */
export const ruleNewSearchSchema = z.object({
  template: z.enum(RELATION_RULE_TEMPLATE_VALUES).optional().catch(undefined),
  /** The pair a category map starts with (an opportunity of the overview). */
  source_category: z.string().max(100).optional().catch(undefined),
  target_category: z.string().max(100).optional().catch(undefined),
});
