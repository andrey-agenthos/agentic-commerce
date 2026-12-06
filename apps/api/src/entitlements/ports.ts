export const ENTITLEMENTS = Symbol('ENTITLEMENTS');

/**
 * What the plan of an organization allows (F03 `entitlements.check`, 03 C-?). F03 is not built:
 * the stub allows everything (91 rule 3). The real one answers from the subscription.
 */
export type Entitlements = {
  has(organizationId: string | null, key: string): Promise<boolean>;
  /**
   * The numeric limit of a key (`staff_seats.max`, `custom_roles.max`), `null` when the plan does
   * not limit it (F03 `entitlements.get_effective`, F02 §8.14).
   */
  limit(organizationId: string, key: string): Promise<number | null>;
};

export class AllowAllEntitlements implements Entitlements {
  has(): Promise<boolean> {
    return Promise.resolve(true);
  }

  limit(): Promise<number | null> {
    return Promise.resolve(null);
  }
}
