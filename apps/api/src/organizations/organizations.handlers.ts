import {
  ApiError,
  EVENT_ACTOR_TYPES,
  assertExpectedVersion,
  checkSlug,
  decodePublicId,
  encodePublicId,
  generateSlug,
  resolveList,
  type EventActorType,
  type ListSpec,
  type OrganizationMembership,
  type organizationCreate,
  type organizationGet,
  type organizationListMine,
  type organizationUpdate,
  type SlugProblem,
} from '@commerce/contracts';
import { and, db, eq, inArray, narrowToOrganization, ne, newId, schema, sql } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import type { AccessResolver } from '../access/resolver.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { organizationError } from './errors.js';
import {
  ORGS_OWNED_PER_USER_MAX,
  SLUG_CHANGE_COOLDOWN_DAYS,
  type OrganizationOptions,
  type OrganizationRoles,
} from './ports.js';
import {
  auditSnapshot,
  eventSnapshot,
  presentOrganization,
  type OrganizationRow,
} from './present.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_SPEC: ListSpec = { sortable: ['name'], defaultSort: [{ field: 'name' }] };
const COLUMNS: SortColumns = { id: sql`o.id`, name: sql`o.name` };

export type OrganizationDeps = {
  roles: OrganizationRoles;
  /** Fills `org_role`, `owner_count` and `my_permissions` (F02.4). */
  access?: AccessResolver | undefined;
  audit: AuditWriter;
  options: OrganizationOptions;
};

function invalid(field: string, reason: string): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason } });
}

/** The user behind a dashboard session or a user-bound token. Keys and apps are not users. */
export function callingUserId(context: OperationContext): string {
  const { actor } = context.principal;
  if (actor.type !== 'user' || actor.id === null) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'user_required' } });
  }
  return actor.id;
}

export function eventActor(context: OperationContext): { type: EventActorType; id: string | null } {
  const { type, id } = context.principal.actor;
  const known = (EVENT_ACTOR_TYPES as readonly string[]).includes(type);
  return { type: known ? (type as EventActorType) : 'system', id };
}

/** `org_<base62>` or a slug. */
function reference(value: string): { id: string } | { slug: string } {
  const id = decodePublicId('org', value);
  return id === undefined ? { slug: value } : { id };
}

async function loadOrganization(value: string): Promise<OrganizationRow | undefined> {
  const ref = reference(value);
  if ('id' in ref) {
    const rows = await db
      .select()
      .from(schema.organization)
      .where(eq(schema.organization.id, ref.id))
      .limit(1);
    return rows[0];
  }
  // The previous slug keeps resolving for 30 days after a change (BR-F02-03).
  const rows = await db
    .select()
    .from(schema.organization)
    .where(
      sql`(${schema.organization.slug} = ${ref.slug} and ${schema.organization.status} <> 'deleted')
        or (${schema.organization.private_metadata}->>'previous_slug' = ${ref.slug}
            and (${schema.organization.private_metadata}->>'previous_slug_expires_at')::timestamptz > now())`,
    )
    .limit(1);
  return rows[0];
}

type Membership = { member_id: string; status: 'active' | 'suspended'; source: string };

async function membershipOf(
  userId: string,
  organizationId: string,
): Promise<Membership | undefined> {
  const result = await db.execute<Membership>(
    sql`select member_id, status, source from scope_resolution.membership_of_user(${userId}::uuid, ${organizationId}::uuid)`,
  );
  return result.rows[0];
}

/** Organizations are never revealed to people outside them: NOT_FOUND, not PERMISSION_DENIED (F01 §8.12). */
function notFound(): ApiError {
  return new ApiError({ code: 'NOT_FOUND' });
}

function slugProblem(problem: SlugProblem): ApiError {
  return invalid('slug', problem === 'reserved' ? 'reserved' : problem);
}

async function slugTaken(slug: string, exceptId?: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.organization.id })
    .from(schema.organization)
    .where(
      and(
        eq(schema.organization.slug, slug),
        ne(schema.organization.status, 'deleted'),
        exceptId === undefined ? undefined : ne(schema.organization.id, exceptId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

function assertWritable(row: OrganizationRow): void {
  switch (row.status) {
    case 'active':
      return;
    case 'read_only':
      throw organizationError('ORG_READ_ONLY');
    case 'suspended':
      throw organizationError('ORG_SUSPENDED');
    case 'pending_deletion':
      throw organizationError('ORG_PENDING_DELETION');
    case 'deleted':
      throw notFound();
  }
}

export function organizationHandlers(deps: OrganizationDeps): {
  listMine: OperationHandler<typeof organizationListMine>;
  create: OperationHandler<typeof organizationCreate>;
  get: OperationHandler<typeof organizationGet>;
  update: OperationHandler<typeof organizationUpdate>;
} {
  const { roles, audit, options, access } = deps;
  const now = options.now ?? (() => new Date());
  const maxOwned = options.maxOwnedOrganizations ?? ORGS_OWNED_PER_USER_MAX;
  const cooldownDays = options.slugChangeCooldownDays ?? SLUG_CHANGE_COOLDOWN_DAYS;
  const slugOptions = { brandNames: options.brandNames ?? [] };

  return {
    // F02 §9.1: every membership of the caller, any status, for the switcher.
    async listMine(input, context) {
      const userId = callingUserId(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'organization.list_mine',
        filter: undefined,
        search: undefined,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<{
        id: string;
        name: string;
        status: 'active' | 'suspended';
        member_id: string;
      }>(sql`
        select o.id, o.name, m.status, m.member_id
          from scope_resolution.memberships_of_user(${userId}::uuid) m
          join organization o on o.id = m.organization_id
         where o.status <> 'deleted'
           and ${after ? keysetWhere(list.sort, after, COLUMNS) : sql`true`}
         order by ${orderBy(list.sort, COLUMNS)}
         limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db.select().from(schema.organization).where(inArray(schema.organization.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const roleRows = await db.execute<{
        organization_id: string;
        role_id: string;
        role_key: string | null;
        role_name: string;
      }>(sql`select * from scope_resolution.org_roles_of_user(${userId}::uuid)`);
      const orgRoles = new Map(
        roleRows.rows.map((r) => [
          r.organization_id,
          { id: encodePublicId('rol', r.role_id), key: r.role_key, name: r.role_name },
        ]),
      );
      // F02.13: the stores the caller can see, per organization (switch targets follow role assignments).
      const storeRows = await db.execute<{ organization_id: string; stores: number }>(
        sql`select organization_id, count(distinct store_id)::int as stores
              from scope_resolution.switch_targets_of_user(${userId}::uuid) group by organization_id`,
      );
      const storeCounts = new Map(storeRows.rows.map((r) => [r.organization_id, r.stores]));
      const items: OrganizationMembership[] = [];
      for (const entry of page.items) {
        const row = byId.get(entry.id);
        if (!row) continue;
        const orgRole = orgRoles.get(entry.id);
        items.push({
          organization: presentOrganization(row),
          membership_status: entry.status,
          org_role: orgRole ?? null,
          stores_count: storeCounts.get(entry.id) ?? 0,
        });
      }
      return { items, page_info: page.page_info };
    },

    // BR-F02-01, BR-F02-02: one transaction creates the organization, its Owner, its roles and the event.
    async create(input, context) {
      const userId = callingUserId(context);
      const users = await db
        .select({
          id: schema.userAccount.id,
          email: schema.userAccount.email,
          verified: schema.userAccount.email_verified_at,
          status: schema.userAccount.status,
        })
        .from(schema.userAccount)
        .where(eq(schema.userAccount.id, userId))
        .limit(1);
      const user = users[0];
      if (user?.status !== 'active' || !user.verified) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { reason: 'email_not_verified' },
        });
      }

      const regions = await db
        .select()
        .from(schema.region)
        .where(eq(schema.region.code, input.default_region_code))
        .limit(1);
      const region = regions[0];
      if (!region) throw new ApiError({ code: 'INVALID_REFERENCE', field: 'default_region_code' });
      // Non-standard regions need `environments.data_residency_choice` (F03), which a new organization has not got yet.
      if (region.status !== 'available' || !region.is_standard) {
        throw organizationError('REGION_NOT_AVAILABLE', { field: 'default_region_code' });
      }
      const homes = await db
        .select({ code: schema.region.code })
        .from(schema.region)
        .where(
          and(
            eq(schema.region.jurisdiction, region.jurisdiction),
            eq(schema.region.is_standard, true),
            eq(schema.region.status, 'available'),
          ),
        )
        .limit(1);
      const home = homes[0];
      if (!home) throw organizationError('REGION_NOT_AVAILABLE', { field: 'default_region_code' });

      const owned = await db.execute<{ count: number }>(
        sql`select scope_resolution.owned_organization_count(${userId}::uuid) as count`,
      );
      if ((owned.rows[0]?.count ?? 0) >= maxOwned) {
        throw organizationError('ORG_LIMIT_REACHED', { details: { limit: maxOwned } });
      }

      let slug: string;
      if (input.slug === undefined) {
        slug = await generateSlug(input.name, 'organization', slugTaken, slugOptions);
      } else {
        const problem = checkSlug(input.slug, 'organization', slugOptions);
        if (problem) throw slugProblem(problem);
        if (await slugTaken(input.slug)) throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        slug = input.slug;
      }

      const organizationId = newId();
      const memberId = newId();
      const primaryEmail = (input.primary_email ?? user.email).toLowerCase();
      const verifiedNow = primaryEmail === user.email.toLowerCase() ? now() : null;
      const actor = { type: 'user' as const, id: userId };
      const inserted = await db
        .insert(schema.organization)
        .values({
          id: organizationId,
          name: input.name,
          slug,
          primary_email: primaryEmail,
          // Pre-filled from the creator's verified email, so it is verified at creation (§5.1).
          primary_email_verified_at: verifiedNow,
          default_region_code: region.code,
          home_region_code: home.code,
          website_url: input.website_url ?? null,
          company_size: input.company_size ?? null,
          industry: input.industry ?? null,
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .onConflictDoNothing({
          target: schema.organization.slug,
          where: sql`status <> 'deleted'`,
        })
        .returning();
      const row = inserted[0];
      // Somebody else took the slug between the check and the insert.
      if (!row) throw new ApiError({ code: 'UNIQUE', field: 'slug' });

      await narrowToOrganization(organizationId);
      await db.insert(schema.organizationMember).values({
        id: memberId,
        organization_id: organizationId,
        user_account_id: userId,
        source: 'owner_bootstrap',
        created_by_type: actor.type,
        created_by_id: actor.id,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      });
      await roles.seedForNewOrganization({ organizationId, ownerMemberId: memberId, actor });

      await emitOrganizationEvent({
        type: 'organization.created',
        subject: { id: organizationId },
        data: eventSnapshot(row),
        actor: eventActor(context),
        actorVia: context.via,
        correlationId: context.requestId,
      });
      await audit.write({
        operation: 'organization.create',
        action: 'create',
        organizationId,
        resource: { type: 'organization', id: organizationId, display: row.name },
        actor,
        before: null,
        after: auditSnapshot(row),
        requestId: context.requestId,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
        via: context.via,
      });
      return presentOrganization(row);
    },

    // The caller must be a member (any status: a suspended member still sees the organization's name).
    async get(input, context) {
      const { principal } = context;
      const row = await loadOrganization(input.id);
      if (!row || row.status === 'deleted') throw notFound();
      if (principal.dashboardSession === true || principal.actor.type === 'user') {
        const userId = callingUserId(context);
        const membership = await membershipOf(userId, row.id);
        if (!membership) throw notFound();
        if (access && membership.status === 'active') {
          // The call is in a platform scope: narrow it to read the organization's own tables.
          await narrowToOrganization(row.id);
          const grant = await access.effectivePermissions(userId, row.id);
          return {
            ...presentOrganization(row),
            owner_count: await access.ownerCount(row.id),
            my_permissions: [...grant.keys()].sort(),
          };
        }
      } else if (principal.organizationId !== row.id) {
        throw notFound();
      }
      return presentOrganization(row);
    },

    // F02 §9.1: `org.settings:write`; the gateway scope is the principal's organization.
    async update(input, context) {
      const { principal } = context;
      const ref = reference(input.id);
      if ('id' in ref ? ref.id !== principal.organizationId : false) throw notFound();
      const rows = await db
        .select()
        .from(schema.organization)
        .where(eq(schema.organization.id, principal.organizationId))
        .for('update')
        .limit(1);
      const before = rows[0];
      if (!before) throw notFound();
      if ('slug' in ref && ref.slug !== before.slug) throw notFound();
      assertWritable(before);
      assertExpectedVersion(before.version, input.expected_version);

      const at = now();
      const changes: Partial<typeof schema.organization.$inferInsert> = {};
      const privateMetadata: Record<string, unknown> = { ...before.private_metadata };
      if (input.name !== undefined) changes.name = input.name;
      if (input.website_url !== undefined) changes.website_url = input.website_url;
      if (input.company_size !== undefined) changes.company_size = input.company_size;
      if (input.industry !== undefined) changes.industry = input.industry;

      if (input.slug !== undefined && input.slug !== before.slug) {
        const problem = checkSlug(input.slug, 'organization', slugOptions);
        if (problem) throw slugProblem(problem);
        const changedAt = privateMetadata['slug_changed_at'];
        if (typeof changedAt === 'string') {
          const nextAllowed = new Date(new Date(changedAt).getTime() + cooldownDays * DAY_MS);
          if (nextAllowed > at) {
            throw organizationError('SLUG_CHANGE_TOO_SOON', {
              details: { next_allowed_at: nextAllowed.toISOString() },
            });
          }
        }
        if (await slugTaken(input.slug, before.id))
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        changes.slug = input.slug;
        privateMetadata['slug_changed_at'] = at.toISOString();
        privateMetadata['previous_slug'] = before.slug;
        privateMetadata['previous_slug_expires_at'] = new Date(
          at.getTime() + cooldownDays * DAY_MS,
        ).toISOString();
      }

      if (
        input.default_region_code !== undefined &&
        input.default_region_code !== before.default_region_code
      ) {
        const regions = await db
          .select()
          .from(schema.region)
          .where(eq(schema.region.code, input.default_region_code))
          .limit(1);
        const region = regions[0];
        if (!region)
          throw new ApiError({ code: 'INVALID_REFERENCE', field: 'default_region_code' });
        if (region.status !== 'available' || !region.is_standard) {
          throw organizationError('REGION_NOT_AVAILABLE', { field: 'default_region_code' });
        }
        changes.default_region_code = region.code;
      }

      if (
        input.primary_email !== undefined &&
        input.primary_email.toLowerCase() !== before.primary_email.toLowerCase()
      ) {
        // BR-F02-04: the old address stays effective until the new one is verified.
        privateMetadata['pending_primary_email'] = input.primary_email.toLowerCase();
        privateMetadata['pending_primary_email_requested_at'] = at.toISOString();
      }
      if (input.remove_logo === true) changes.logo_storage_key = null;

      const updatedRows = await db
        .update(schema.organization)
        .set({
          ...changes,
          private_metadata: privateMetadata,
          version: before.version + 1,
          updated_at: at,
          updated_by_type: principal.actor.type,
          updated_by_id: principal.actor.id,
        })
        .where(eq(schema.organization.id, before.id))
        .returning();
      const after = updatedRows[0];
      if (!after) throw notFound();

      const diff: Record<string, [unknown, unknown]> = {};
      const was = auditSnapshot(before);
      const now_ = auditSnapshot(after);
      for (const key of Object.keys(now_)) {
        if (was[key] !== now_[key]) diff[key] = [was[key], now_[key]];
      }
      await emitOrganizationEvent({
        type: 'organization.updated',
        subject: { id: before.id },
        data: eventSnapshot(after),
        changes: diff,
        actor: eventActor(context),
        actorVia: context.via,
        correlationId: context.requestId,
      });
      await audit.write({
        operation: 'organization.update',
        action: 'update',
        organizationId: before.id,
        resource: { type: 'organization', id: before.id, display: after.name },
        actor: principal.actor,
        before: was,
        after: now_,
        requestId: context.requestId,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
        via: context.via,
      });
      return presentOrganization(after);
    },
  };
}

export { encodePublicId };
