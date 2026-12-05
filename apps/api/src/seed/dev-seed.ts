import { hashPassword } from '@commerce/auth';
import { db, narrowToOrganization, newId, runInScope, schema, sql } from '@commerce/db';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { ProvisioningEngine } from '../environments/engine.js';
import { defaultProviders } from '../environments/providers.js';
import { UnlimitedPlan } from '../environments/ports.js';
import { createStore } from '../environments/service.js';
import { DatabaseRoles } from '../roles/system-roles.js';

// Local development data: one verified staff user and, for that user, a demo organization with a
// store and its environments, provisioned the way the API provisions them. Used by
// `pnpm db:seed` (dev-user.ts) and by the tests that sign in through the real gateway.

export const DEMO_ORGANIZATION = { name: 'Demo Trgovina', slug: 'demo' } as const;
export const DEMO_STORE = { name: 'Demo Store', slug: 'webshop' } as const;

export async function seedDevUser(input: {
  email: string;
  password: string;
  fullName: string;
}): Promise<{ userId: string; outcome: 'created' | 'updated' }> {
  const passwordHash = await hashPassword(input.password);
  const now = new Date();
  const email = input.email;
  return runInScope({ kind: 'platform' }, async () => {
    const [existing] = await db
      .select({ id: schema.userAccount.id })
      .from(schema.userAccount)
      .where(
        sql`${schema.userAccount.email} = ${email} and ${schema.userAccount.status} <> 'deleted'`,
      )
      .limit(1);

    const fields = {
      status: 'active' as const,
      email_verified_at: true,
      password_set_at: now,
      // Marks the password as checked, so the first sign-in does not call the breach corpus.
      password_breach_checked_at: now,
      must_change_password: false,
      failed_login_count: 0,
      locked_until: null,
    };
    let userId: string;
    if (existing) {
      userId = existing.id;
      await db
        .update(schema.userAccount)
        .set({ ...fields, full_name: input.fullName })
        .where(sql`${schema.userAccount.id} = ${userId}`);
    } else {
      const [created] = await db
        .insert(schema.userAccount)
        .values({
          ...fields,
          email,
          full_name: input.fullName,
          timezone: 'Europe/Sarajevo',
          terms_accepted_at: now,
          terms_version: 'dev',
        })
        .returning({ id: schema.userAccount.id });
      if (!created) throw new Error('The user was not created.');
      userId = created.id;
    }

    const updated = await db
      .update(schema.userIdentity)
      .set({ password_hash: passwordHash, provider_email: email, provider_email_verified: true })
      .where(
        sql`${schema.userIdentity.user_account_id} = ${userId} and ${schema.userIdentity.provider} = 'credential'`,
      )
      .returning({ id: schema.userIdentity.id });
    if (updated.length === 0) {
      await db.insert(schema.userIdentity).values({
        user_account_id: userId,
        provider: 'credential',
        provider_subject: userId,
        provider_email: email,
        provider_email_verified: true,
        password_hash: passwordHash,
      });
    }
    return { userId, outcome: existing ? ('updated' as const) : ('created' as const) };
  });
}

export type DemoTenant = {
  organizationId: string;
  storeId: string;
  environmentIds: string[];
  outcome: 'created' | 'existing';
};

/**
 * The demo organization (`demo`), owned by `userId`, with the store `webshop` and its production
 * and sandbox environments, run through the provisioning engine until they are `active`.
 * Idempotent: a second run finds the organization and changes nothing.
 */
export async function seedDemoTenant(userId: string): Promise<DemoTenant> {
  const audit = new DatabaseAuditWriter();
  const actor = { type: 'user' as const, id: userId };

  const created = await runInScope({ kind: 'platform' }, async () => {
    const [existing] = await db
      .select()
      .from(schema.organization)
      .where(
        sql`${schema.organization.slug} = ${DEMO_ORGANIZATION.slug} and ${schema.organization.status} <> 'deleted'`,
      )
      .limit(1);
    if (existing) return { organizationId: existing.id, fresh: false };

    const [user] = await db
      .select({ email: schema.userAccount.email })
      .from(schema.userAccount)
      .where(sql`${schema.userAccount.id} = ${userId}`)
      .limit(1);
    if (!user) throw new Error('The user does not exist.');
    const organizationId = newId();
    const memberId = newId();
    await db.insert(schema.organization).values({
      id: organizationId,
      name: DEMO_ORGANIZATION.name,
      slug: DEMO_ORGANIZATION.slug,
      primary_email: user.email,
      primary_email_verified_at: new Date(),
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
      created_by_type: 'user',
      created_by_id: userId,
    });
    await narrowToOrganization(organizationId);
    await db.insert(schema.organizationMember).values({
      id: memberId,
      organization_id: organizationId,
      user_account_id: userId,
      source: 'owner_bootstrap',
      created_by_type: 'user',
      created_by_id: userId,
    });
    await new DatabaseRoles().seedForNewOrganization({
      organizationId,
      ownerMemberId: memberId,
      actor,
    });
    return { organizationId, fresh: true };
  });

  const { organizationId } = created;
  const stores = await runInScope({ kind: 'organization', organizationId }, async () => {
    const [existing] = await db
      .select()
      .from(schema.store)
      .where(sql`${schema.store.slug} = ${DEMO_STORE.slug} and ${schema.store.status} <> 'deleted'`)
      .limit(1);
    if (existing) return { store: existing, fresh: false };
    const result = await createStore(
      { audit, limits: new UnlimitedPlan() },
      {
        organizationId,
        organizationStatus: 'active',
        defaultRegionCode: 'eu-central',
        name: DEMO_STORE.name,
        slug: DEMO_STORE.slug,
        withSandbox: true,
      },
      { actor, requestId: 'seed' },
    );
    return { store: result.store, fresh: true };
  });

  // The API does this in the background; the seed waits so the dashboard works right away.
  const engine = new ProvisioningEngine({ providers: defaultProviders(), audit });
  await engine.runDue();

  const environmentIds = await runInScope({ kind: 'organization', organizationId }, async () => {
    const rows = await db
      .select({ id: schema.environment.id })
      .from(schema.environment)
      .where(sql`${schema.environment.store_id} = ${stores.store.id}`);
    return rows.map((row) => row.id);
  });
  return {
    organizationId,
    storeId: stores.store.id,
    environmentIds,
    outcome: created.fresh || stores.fresh ? 'created' : 'existing',
  };
}
