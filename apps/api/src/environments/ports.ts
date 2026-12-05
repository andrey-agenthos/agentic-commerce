import type { ActorType } from '@commerce/db';

export const PLAN_LIMITS = Symbol('PLAN_LIMITS');

/**
 * What the plan allows (F03 `entitlements.check`, 03 S-03). F03 is not built: the stub allows
 * everything (91 rule 3). `wouldBe` is the count after the change, e.g. the stores of the
 * organization including the one being created.
 */
export type PlanLimits = {
  allows(input: {
    organizationId: string;
    key: 'stores.max' | 'environments.non_production_per_store.max';
    wouldBe: number;
    /** The store, for the per-store key. */
    storeId?: string;
  }): Promise<boolean>;
};

export class UnlimitedPlan implements PlanLimits {
  allows(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

/** Who asks for a store or an environment, and the request facts the audit entry records. */
export type RequestMeta = {
  actor: { type: ActorType; id: string | null; display?: string | null };
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
  via?: Record<string, unknown> | undefined;
};

/** The standard names of the environment types (the default name and slug part). */
export const ENVIRONMENT_NAMES = {
  production: 'Production',
  staging: 'Staging',
  development: 'Development',
  sandbox: 'Sandbox',
} as const;
