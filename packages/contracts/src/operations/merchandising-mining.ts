// F11 §9.1.2 co-purchase and co-view mining (slice F11.6, layers 3–4 of §8.4–8.5): the mining
// run, its pair statistics and the evidence of a pair. Runs are `relation_rule_run` rows of job type
// `copurchase_mining`, listed by F11.4's `merchandising_job.*` and announced by its
// `merchandising.job.*` and `merchandising.relations.bulk_changed` events.
// Handlers: apps/api/src/merchandising/mining.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { MerchandisingJobRunSchema } from './merchandising-rule.js';
import { registry } from './registry.js';

export const COPURCHASE_SIGNAL_VALUES = [
  'co_purchase',
  'co_view',
  'co_cart',
  'view_then_buy',
] as const;
export const COPURCHASE_CLASSIFICATION_VALUES = [
  'complement',
  'substitute',
  'ambiguous',
  'noise',
] as const;

const Ref = z.string().min(1).max(100);
const Decimal = z.string();

/** §5.4 one row of pair statistics. Ids are `prd_…` at product level, `cat_…` at category level. */
export const CopurchaseStatSchema = z.object({
  signal: z.enum(COPURCHASE_SIGNAL_VALUES),
  level: z.enum(['product', 'category']),
  antecedent_id: z.string(),
  consequent_id: z.string(),
  window_days: z.number().int(),
  pair_count: Decimal,
  pair_count_raw: z.number().int(),
  antecedent_count: Decimal,
  consequent_count: Decimal,
  total_count: Decimal,
  support: Decimal,
  confidence: Decimal,
  lift: Decimal,
  score: Decimal,
  seasonal_factor: Decimal.nullable(),
  substitution_index: Decimal.nullable(),
  classification: z.enum(COPURCHASE_CLASSIFICATION_VALUES).nullable(),
  computed_at: z.string(),
});
export type CopurchaseStat = z.infer<typeof CopurchaseStatSchema>;

export const copurchaseRun = registry.define({
  name: 'copurchase.run',
  surface: 'admin',
  kind: 'action',
  title: 'Run co-purchase mining',
  summary:
    'Queues a co-purchase and co-view mining run (§8.4–8.5): baskets from orders, pair statistics, complement vs substitute classification, then frequently-bought-together and alternative edges. Every run recomputes the whole window (`full` is accepted for the weekly full run). CONFLICT while a run is queued or running.',
  input: z.object({ full: z.boolean().optional() }),
  output: MerchandisingJobRunSchema,
  permissions: ['merchandising:write'],
});

export const copurchaseStats = registry.define({
  name: 'copurchase.stats',
  surface: 'admin',
  kind: 'read_action',
  title: 'Co-purchase statistics of a product',
  summary:
    'The top pairs of a product as antecedent with support, confidence, lift, score and classification, by score. `signal` defaults to co_purchase; `window_days` to the long window of the signal.',
  input: z.object({
    product_id: Ref,
    signal: z.enum(COPURCHASE_SIGNAL_VALUES).optional(),
    window_days: z.coerce.number().int().min(1).max(3650).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
  output: z.object({ items: z.array(CopurchaseStatSchema) }),
  permissions: ['merchandising:read'],
  http: { method: 'GET', path: '/product/{product_id}/copurchase-stats' },
});

export const relationEvidence = registry.define({
  name: 'relation.evidence',
  surface: 'admin',
  kind: 'read_action',
  title: 'Evidence of a product pair',
  summary:
    'What the mining jobs know about source → target: the co-purchase, co-view, co-cart and view-then-buy statistics of the long window and the classification. `rules_matching` lists the relation rules that made an edge of the pair. Embeddings and LLM evidence come with their slices (null until then).',
  input: z.object({ source_product_id: Ref, target_product_id: Ref }),
  output: z.object({
    copurchase: CopurchaseStatSchema.nullable(),
    coview: CopurchaseStatSchema.nullable(),
    cocart: CopurchaseStatSchema.nullable(),
    view_then_buy: CopurchaseStatSchema.nullable(),
    classification: z.enum(COPURCHASE_CLASSIFICATION_VALUES).nullable(),
    rules_matching: z.array(z.string()),
    embedding_cosine: Decimal.nullable(),
    llm: z.object({ confidence: Decimal, reason: z.string().nullable() }).nullable(),
  }),
  permissions: ['merchandising:read'],
  http: { method: 'GET', path: '/relation-evidence' },
});

export const merchandisingRelationSuggested = eventRegistry.define({
  type: 'merchandising.relation.suggested',
  emitterModule: 'F11',
  subjectType: 'relation_rule_run',
  description:
    'A job finished with new suggested edges for the suggestions inbox (staff notification).',
  data: z.object({
    job_run_id: z.string(),
    count: z.number().int(),
    product_ids: z.array(z.string()).max(1000),
  }),
  sample: {
    job_run_id: 'mjr_0000000000000000000000',
    count: 40,
    product_ids: ['prd_0000000000000000000000'],
  },
  requiredPermission: 'merchandising:read',
});
