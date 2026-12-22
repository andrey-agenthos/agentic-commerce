import { ApiError, decodePublicId } from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { notFound } from '../attributes/support.js';
import type { CustomerDirectory } from './ports.js';
import { seedDefinitions, seedFrequencyCaps } from './seeds.js';

// Row access of the F19.1 tables. Every call runs inside the caller's environment scope.

type SettingsRow = schema.AutomationSettingsRow;

/** §5.1: the settings row of the environment, created with the defaults and seeds on first use. */
export async function ensureSettings(
  environmentId: string,
  options: { lock?: boolean } = {},
): Promise<SettingsRow> {
  const select = async () => {
    const query = db
      .select()
      .from(schema.automationSettings)
      .where(eq(schema.automationSettings.environment_id, environmentId))
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    return row;
  };
  const existing = await select();
  if (existing) return existing;
  const inserted = await db
    .insert(schema.automationSettings)
    .values({ environment_id: environmentId, created_by_type: 'system' })
    .onConflictDoNothing()
    .returning();
  if (inserted.length > 0) {
    await seedDefinitions(environmentId);
    await seedFrequencyCaps(environmentId, { emailActive: true });
  }
  const row = await select();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  return row;
}

export async function findAttributeDefinition(
  environmentId: string,
  key: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<schema.CustomerAttributeDefinitionRow> {
  const query = db
    .select()
    .from(schema.customerAttributeDefinition)
    .where(
      and(
        eq(schema.customerAttributeDefinition.environment_id, environmentId),
        eq(schema.customerAttributeDefinition.key, key),
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field ?? 'key');
  return row;
}

/** BR-F19-06: a profile holds a value of the attribute, or something references it. */
export async function isTypeLocked(row: schema.CustomerAttributeDefinitionRow): Promise<boolean> {
  if (row.usage_count > 0) return true;
  const found = await db.execute(sql`
    select 1 from customer_profile
     where environment_id = ${row.environment_id}::uuid and attributes ? ${row.key}
     limit 1`);
  return found.rows.length > 0;
}

/** `evd_…` or `name:<name>`. */
export async function findEventDefinition(
  environmentId: string,
  ref: string,
  options: { lock?: boolean } = {},
): Promise<schema.EventDefinitionRow> {
  let where;
  if (ref.startsWith('name:')) {
    where = eq(schema.eventDefinition.name, ref.slice('name:'.length));
  } else {
    const id = decodePublicId('evd', ref);
    if (id === undefined) throw notFound('id');
    where = eq(schema.eventDefinition.id, id);
  }
  const query = db
    .select()
    .from(schema.eventDefinition)
    .where(and(eq(schema.eventDefinition.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

export async function findProfile(
  customerId: string,
  options: { lock?: boolean } = {},
): Promise<schema.CustomerProfileRow | null> {
  const query = db
    .select()
    .from(schema.customerProfile)
    .where(eq(schema.customerProfile.customer_id, customerId))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  return row ?? null;
}

/** §5.3: creates the profile of a customer when it is missing (lazily, consumer or backfill). */
export async function ensureProfile(
  environmentId: string,
  customer: { id: string; created_at: Date; locale: string | null },
  options: { lock?: boolean } = {},
): Promise<schema.CustomerProfileRow> {
  await db
    .insert(schema.customerProfile)
    .values({
      customer_id: customer.id,
      environment_id: environmentId,
      first_seen_at: customer.created_at,
      locale: customer.locale,
    })
    .onConflictDoNothing();
  const row = await findProfile(customer.id, options);
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  return row;
}

export const BACKFILL_JOB = 'automations.profile_backfill';
const BACKFILL_BATCH = 1000;
const BACKFILL_BATCHES_PER_RUN = 20;

/** Creates the missing profiles of the current environment; returns how many it created. */
export async function backfillEnvironment(
  environmentId: string,
  customers: CustomerDirectory,
  batches = BACKFILL_BATCHES_PER_RUN,
): Promise<number> {
  let created = 0;
  for (let batch = 0; batch < batches; batch += 1) {
    const missing = await customers.withoutProfile(BACKFILL_BATCH);
    if (missing.length === 0) break;
    const rows = await db
      .insert(schema.customerProfile)
      .values(
        missing.map((customer) => ({
          customer_id: customer.id,
          environment_id: environmentId,
          first_seen_at: customer.created_at,
          locale: customer.locale,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: schema.customerProfile.customer_id });
    created += rows.length;
    if (missing.length < BACKFILL_BATCH) break;
  }
  return created;
}

/** The `automations.profile_backfill` job: every active environment, in its own scope. */
export async function backfillTick(customers: CustomerDirectory): Promise<number> {
  const environments = await runCrossEnv('automation_profile_backfill', async () => {
    const found = await db.execute<{ id: string; organization_id: string }>(sql`
      select id, organization_id from environment where status = 'active'`);
    return found.rows;
  });
  let created = 0;
  for (const environment of environments) {
    created += await runInScope(
      {
        kind: 'environment',
        organizationId: environment.organization_id,
        environmentId: environment.id,
      },
      async () => {
        await ensureSettings(environment.id);
        return backfillEnvironment(environment.id, customers);
      },
    );
  }
  return created;
}
