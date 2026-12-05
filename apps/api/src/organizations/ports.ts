import type { ActorType } from '@commerce/db';

export const ORGANIZATION_ROLES = Symbol('ORGANIZATION_ROLES');
export const ORGANIZATION_OPTIONS = Symbol('ORGANIZATION_OPTIONS');

/** What the organization operations need from the roles of F02.3/F02.4. */
export type OrganizationRoles = {
  /**
   * Seeds the 11 system roles of a new organization and gives the creator's member the Owner
   * role (BR-F02-02). Runs inside the creating transaction, in the new organization's scope.
   */
  seedForNewOrganization(input: {
    organizationId: string;
    ownerMemberId: string;
    actor: { type: ActorType; id: string | null };
  }): Promise<void>;
};

/** Stands in until F02.3 seeds roles (91 rule 3). */
export class NoRolesYet implements OrganizationRoles {
  seedForNewOrganization(): Promise<void> {
    return Promise.resolve();
  }
}

export type OrganizationOptions = {
  /** Platform brand names; a slug containing one is reserved (BR-F02-03). */
  brandNames?: readonly string[];
  /** Default 10 (`ORGS_OWNED_PER_USER_MAX`). */
  maxOwnedOrganizations?: number;
  /** Default 30 (BR-F02-03). */
  slugChangeCooldownDays?: number;
  now?: () => Date;
};

export const ORGS_OWNED_PER_USER_MAX = 10;
export const SLUG_CHANGE_COOLDOWN_DAYS = 30;
