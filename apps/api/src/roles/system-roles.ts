import { SYSTEM_ROLES, SYSTEM_ROLE_VERSION } from '@commerce/contracts';
import { db, newId, schema, type ActorType } from '@commerce/db';
import type { OrganizationRoles } from '../organizations/ports.js';

/**
 * Seeds the 11 system roles of F02 §11.3 with the permission matrices generated from §11.2
 * (`SYSTEM_ROLES`). Runs in the organization scope of the creating transaction.
 */
export class DatabaseRoles implements OrganizationRoles {
  async seedForNewOrganization(input: {
    organizationId: string;
    ownerMemberId: string;
    actor: { type: ActorType; id: string | null };
  }): Promise<void> {
    const roles = SYSTEM_ROLES.map((definition) => ({ definition, id: newId() }));
    await db.insert(schema.role).values(
      roles.map(({ definition, id }) => ({
        id,
        organization_id: input.organizationId,
        level: definition.level,
        key: definition.key as (typeof schema.SYSTEM_ROLE_KEYS)[number],
        is_system: true,
        name: definition.name,
        has_super_access: definition.has_super_access,
        system_version: SYSTEM_ROLE_VERSION,
        created_by_type: input.actor.type,
        created_by_id: input.actor.id,
      })),
    );
    await db.insert(schema.rolePermission).values(
      roles.flatMap(({ definition, id }) =>
        definition.permissions.map((code) => ({
          organization_id: input.organizationId,
          role_id: id,
          permission_code: code,
        })),
      ),
    );
    // BR-F02-02: the creator is the Owner.
    const owner = roles.find(({ definition }) => definition.key === 'owner');
    if (owner) {
      await db.insert(schema.roleAssignment).values({
        organization_id: input.organizationId,
        member_id: input.ownerMemberId,
        role_id: owner.id,
        scope_type: 'organization',
        source: 'system',
        granted_by_user_id: input.actor.id,
        created_by_type: input.actor.type,
        created_by_id: input.actor.id,
      });
    }
  }
}
