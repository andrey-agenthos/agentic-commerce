import {
  ApiError,
  EVENT_ACTOR_TYPES,
  checkSlug,
  generateSlug,
  type EventActorType,
} from '@commerce/contracts';
import { and, db, eq, ne, newId, schema, sql, type ActorType } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import type { AuditWriter } from '../audit/ports.js';
import { organizationError } from '../organizations/errors.js';
import { environmentError } from './errors.js';
import { ENVIRONMENT_NAMES, type PlanLimits, type RequestMeta } from './ports.js';
import {
  environmentAuditSnapshot,
  environmentEventSnapshot,
  storeAuditSnapshot,
  storeEventSnapshot,
  type EnvironmentRow,
  type StoreRow,
} from './present.js';

export type ServiceDeps = {
  audit: AuditWriter;
  limits: PlanLimits;
  /** Platform brand names; a slug containing one is reserved (BR-F02-03). */
  brandNames?: readonly string[];
};

type EnvironmentType = 'production' | 'staging' | 'development' | 'sandbox';

export function eventActorOf(type: ActorType): EventActorType {
  return (EVENT_ACTOR_TYPES as readonly string[]).includes(type)
    ? (type as EventActorType)
    : 'system';
}

function invalid(field: string, reason: string): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason } });
}

/** BR-F02-40/51: only an `active` organization gets new stores and environments. */
export function assertOrganizationActive(status: string): void {
  switch (status) {
    case 'active':
      return;
    case 'read_only':
      throw organizationError('ORG_READ_ONLY');
    case 'suspended':
      throw organizationError('ORG_SUSPENDED');
    default:
      throw organizationError('ORG_PENDING_DELETION');
  }
}

/** A region new environments may use: `available`, and the standard one until F03 sells residency choice (OQ-F02-11 a). */
export async function assertRegionUsable(code: string, field: string): Promise<void> {
  const rows = await db.select().from(schema.region).where(eq(schema.region.code, code)).limit(1);
  const region = rows[0];
  if (!region) throw new ApiError({ code: 'INVALID_REFERENCE', field });
  if (region.status !== 'available' || !region.is_standard) {
    throw organizationError('REGION_NOT_AVAILABLE', { field });
  }
}

/** The newest `available` release of the channel; `early_access` may also run the stable ones. */
export async function latestPlatformVersion(channel: 'stable' | 'early_access'): Promise<string> {
  const channels = channel === 'early_access' ? ['stable', 'early_access'] : ['stable'];
  const found = await db.execute<{ version: string }>(sql`
    select version from platform_release
     where status = 'available' and channel in (${sql.join(
       channels.map((c) => sql`${c}`),
       sql`, `,
     )})
     order by string_to_array(version, '.')::int[] desc
     limit 1`);
  const version = found.rows[0]?.version;
  if (!version) throw new Error('No platform release is available.');
  return version;
}

async function environmentSlugTaken(slug: string): Promise<boolean> {
  const found = await db.execute<{ taken: boolean }>(
    sql`select scope_resolution.environment_slug_taken(${slug}) as taken`,
  );
  return found.rows[0]?.taken ?? false;
}

async function chooseEnvironmentSlug(
  requested: string | undefined,
  base: string,
  brandNames: readonly string[],
): Promise<string> {
  if (requested !== undefined) {
    const problem = checkSlug(requested, 'environment', { brandNames });
    if (problem) throw invalid('slug', problem);
    if (await environmentSlugTaken(requested))
      throw new ApiError({ code: 'UNIQUE', field: 'slug' });
    return requested;
  }
  return generateSlug(base, 'environment', environmentSlugTaken, { brandNames });
}

export type NewEnvironment = {
  organizationId: string;
  store: Pick<StoreRow, 'id' | 'slug' | 'name' | 'default_region_code'>;
  name: string;
  slug?: string | undefined;
  type: EnvironmentType;
  regionCode: string;
  releaseChannel: 'stable' | 'early_access';
  source: { kind: 'empty' } | { kind: 'sample_data'; sample_dataset: string };
  color?: string | undefined;
  description?: string | undefined;
};

/** The environment row and its `provision` operation, in the open organization scope. Emits and audits nothing. */
async function insertEnvironment(
  deps: ServiceDeps,
  input: NewEnvironment,
  meta: RequestMeta,
): Promise<{ environment: EnvironmentRow; operationId: string }> {
  const slug = await chooseEnvironmentSlug(
    input.slug,
    `${input.store.slug}-${input.type}`,
    deps.brandNames ?? [],
  );
  const version = await latestPlatformVersion(input.releaseChannel);
  const actor = { created_by_type: meta.actor.type, created_by_id: meta.actor.id };
  const [environment] = await db
    .insert(schema.environment)
    .values({
      organization_id: input.organizationId,
      store_id: input.store.id,
      name: input.name,
      slug,
      type: input.type,
      region_code: input.regionCode,
      platform_version: version,
      release_channel: input.releaseChannel,
      auto_upgrade_minor: input.type !== 'production',
      color: input.color ?? null,
      description: input.description ?? null,
      ...actor,
    })
    .returning();
  if (!environment) throw new Error('The environment was not created.');
  const [operation] = await db
    .insert(schema.environmentOperation)
    .values({
      organization_id: input.organizationId,
      store_id: input.store.id,
      environment_id: environment.id,
      type: 'provision',
      params: {
        source: input.source.kind,
        ...('sample_dataset' in input.source
          ? { sample_dataset: input.source.sample_dataset }
          : {}),
      },
      requested_by_type: meta.actor.type,
      requested_by_id: meta.actor.id,
      is_mutating: true,
      ...actor,
    })
    .returning({ id: schema.environmentOperation.id });
  if (!operation) throw new Error('The operation was not created.');
  return { environment, operationId: operation.id };
}

async function announceEnvironment(
  environment: EnvironmentRow,
  store: { id: string },
  meta: RequestMeta,
  deps: ServiceDeps,
): Promise<void> {
  await emitOrganizationEvent({
    type: 'environment.created',
    subject: { id: environment.id },
    data: environmentEventSnapshot(environment),
    actor: { type: eventActorOf(meta.actor.type), id: meta.actor.id },
    actorVia: meta.via,
    correlationId: meta.requestId,
  });
  await deps.audit.write({
    operation: 'environment.create',
    action: 'create',
    organizationId: environment.organization_id,
    storeId: store.id,
    environmentId: environment.id,
    resource: { type: 'environment', id: environment.id, display: environment.name },
    actor: meta.actor,
    before: null,
    after: environmentAuditSnapshot(environment),
    requestId: meta.requestId,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
    via: meta.via,
  });
}

export type NewStore = {
  organizationId: string;
  organizationStatus: string;
  defaultRegionCode: string;
  name: string;
  slug?: string | undefined;
  regionCode?: string | undefined;
  description?: string | undefined;
  color?: string | undefined;
  withSandbox: boolean;
  productionSource?: NewEnvironment['source'];
};

/**
 * BR-F02-40: a store, its production environment and (by default) a sandbox, each with its
 * `provision` operation, in the caller's transaction (organization scope). The environments
 * start in `provisioning`; the engine makes them `active`.
 */
export async function createStore(deps: ServiceDeps, input: NewStore, meta: RequestMeta) {
  assertOrganizationActive(input.organizationStatus);
  const regionCode = input.regionCode ?? input.defaultRegionCode;
  await assertRegionUsable(regionCode, 'default_region_code');

  const count = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.store)
    .where(ne(schema.store.status, 'deleted'));
  const stores = count[0]?.n ?? 0;
  if (
    !(await deps.limits.allows({
      organizationId: input.organizationId,
      key: 'stores.max',
      wouldBe: stores + 1,
    }))
  ) {
    throw environmentError('PLAN_LIMIT_EXCEEDED', { details: { limit: 'stores.max' } });
  }

  const brandNames = deps.brandNames ?? [];
  const taken = async (slug: string) =>
    (
      await db
        .select({ id: schema.store.id })
        .from(schema.store)
        .where(and(eq(schema.store.slug, slug), ne(schema.store.status, 'deleted')))
        .limit(1)
    ).length > 0;
  let slug: string;
  if (input.slug === undefined) {
    slug = await generateSlug(input.name, 'store', taken, { brandNames });
  } else {
    const problem = checkSlug(input.slug, 'store', { brandNames });
    if (problem) throw invalid('slug', problem);
    if (await taken(input.slug)) throw new ApiError({ code: 'UNIQUE', field: 'slug' });
    slug = input.slug;
  }

  const [store] = await db
    .insert(schema.store)
    .values({
      id: newId(),
      organization_id: input.organizationId,
      name: input.name,
      slug,
      description: input.description ?? null,
      color: input.color ?? null,
      default_region_code: regionCode,
      created_by_type: meta.actor.type,
      created_by_id: meta.actor.id,
    })
    .returning();
  if (!store) throw new Error('The store was not created.');

  const production = await insertEnvironment(
    deps,
    {
      organizationId: input.organizationId,
      store,
      name: ENVIRONMENT_NAMES.production,
      type: 'production',
      regionCode,
      releaseChannel: 'stable',
      source: input.productionSource ?? { kind: 'empty' },
    },
    meta,
  );
  const environments = [production.environment];
  const operationIds = [production.operationId];
  if (input.withSandbox) {
    const sandbox = await insertEnvironment(
      deps,
      {
        organizationId: input.organizationId,
        store,
        name: ENVIRONMENT_NAMES.sandbox,
        type: 'sandbox',
        regionCode,
        releaseChannel: 'stable',
        source: { kind: 'empty' },
      },
      meta,
    );
    environments.push(sandbox.environment);
    operationIds.push(sandbox.operationId);
  }
  const [linked] = await db
    .update(schema.store)
    .set({ production_environment_id: production.environment.id })
    .where(eq(schema.store.id, store.id))
    .returning();
  const created = linked ?? store;

  await emitOrganizationEvent({
    type: 'store.created',
    subject: { id: created.id },
    data: storeEventSnapshot(created),
    actor: { type: eventActorOf(meta.actor.type), id: meta.actor.id },
    actorVia: meta.via,
    correlationId: meta.requestId,
  });
  await deps.audit.write({
    operation: 'store.create',
    action: 'create',
    organizationId: created.organization_id,
    storeId: created.id,
    resource: { type: 'store', id: created.id, display: created.name },
    actor: meta.actor,
    before: null,
    after: storeAuditSnapshot(created),
    requestId: meta.requestId,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
    via: meta.via,
  });
  for (const environment of environments)
    await announceEnvironment(environment, created, meta, deps);
  return { store: created, environments, operationIds };
}

/** BR-F02-51 for a non-production environment of an existing store, in the caller's transaction. */
export async function createEnvironment(
  deps: ServiceDeps,
  input: Omit<NewEnvironment, 'organizationId' | 'regionCode'> & {
    organizationId: string;
    organizationStatus: string;
    regionCode?: string | undefined;
  },
  meta: RequestMeta,
) {
  assertOrganizationActive(input.organizationStatus);
  if (input.type === 'production') throw environmentError('PRODUCTION_ENVIRONMENT_EXISTS');
  const regionCode = input.regionCode ?? input.store.default_region_code;
  await assertRegionUsable(regionCode, 'region_code');

  const counted = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.environment)
    .where(
      and(
        eq(schema.environment.store_id, input.store.id),
        ne(schema.environment.type, 'production'),
        ne(schema.environment.status, 'deleted'),
      ),
    );
  const nonProduction = counted[0]?.n ?? 0;
  if (
    !(await deps.limits.allows({
      organizationId: input.organizationId,
      key: 'environments.non_production_per_store.max',
      wouldBe: nonProduction + 1,
      storeId: input.store.id,
    }))
  ) {
    throw environmentError('PLAN_LIMIT_EXCEEDED', {
      details: { limit: 'environments.non_production_per_store.max' },
    });
  }
  const nameTaken = await db
    .select({ id: schema.environment.id })
    .from(schema.environment)
    .where(
      and(
        eq(schema.environment.store_id, input.store.id),
        sql`lower(${schema.environment.name}) = lower(${input.name})`,
      ),
    )
    .limit(1);
  if (nameTaken.length > 0) throw new ApiError({ code: 'UNIQUE', field: 'name' });

  const created = await insertEnvironment(deps, { ...input, regionCode }, meta);
  await announceEnvironment(created.environment, input.store, meta, deps);
  return created;
}
