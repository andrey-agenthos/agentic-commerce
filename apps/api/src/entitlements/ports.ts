export const ENTITLEMENTS = Symbol('ENTITLEMENTS');

/**
 * What the plan of an organization allows (F03 `entitlements.check`, 03 C-?). F03 is not built:
 * the stub allows everything (91 rule 3). The real one answers from the subscription.
 */
export type Entitlements = {
  has(organizationId: string | null, key: string): Promise<boolean>;
};

export class AllowAllEntitlements implements Entitlements {
  has(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
