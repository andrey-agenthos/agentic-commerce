import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { generateToken, hashToken } from '../api-keys/token.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { ProvisioningEngine } from '../environments/engine.js';
import { UnlimitedPlan } from '../environments/ports.js';
import { defaultProviders } from '../environments/providers.js';
import { createStore } from '../environments/service.js';

// Local development and CI data for the Olymp Sport storefront (web-shop-app, spec
// 91-delivery-plan W0.3): the stores `fitnesoprema` and `proteini` in the demo organization,
// each with an active production environment and a secret key. Everything else (locales,
// channel, publishable key, catalog) goes through the Admin API with that key, from
// web-shop-app's `seed:catalog`. Only the stores and their secret keys are written directly, like
// `pnpm db:seed` (local tooling, 91 W0.3).

export const OLYMP_STORES = [
  { name: 'Fitnesoprema', slug: 'fitnesoprema' },
  { name: 'Proteini', slug: 'proteini' },
] as const;

/** Name of the seed's secret key; a rerun revokes the old one and mints a new token. */
export const OLYMP_SEED_KEY_NAME = 'olymp-seed';

export type OlympSeedStore = {
  slug: string;
  environmentId: string;
  /** `{slug}.{region}` of the environment host `{slug}.{region}.api.{platform}`. */
  hostLabel: string;
  secretKey: string;
};

export async function seedOlympStores(input: {
  userId: string;
  organizationId: string;
  pepper: { id: string; secret: string };
}): Promise<OlympSeedStore[]> {
  const audit = new DatabaseAuditWriter();
  const actor = { type: 'user' as const, id: input.userId };
  const { organizationId } = input;

  const storeIds: string[] = [];
  for (const wanted of OLYMP_STORES) {
    const storeId = await runInScope({ kind: 'organization', organizationId }, async () => {
      const [existing] = await db
        .select({ id: schema.store.id })
        .from(schema.store)
        .where(sql`${schema.store.slug} = ${wanted.slug} and ${schema.store.status} <> 'deleted'`)
        .limit(1);
      if (existing) return existing.id;
      const result = await createStore(
        { audit, limits: new UnlimitedPlan() },
        {
          organizationId,
          organizationStatus: 'active',
          defaultRegionCode: 'eu-central',
          name: wanted.name,
          slug: wanted.slug,
          withSandbox: false,
        },
        { actor, requestId: 'seed-olymp' },
      );
      return result.store.id;
    });
    storeIds.push(storeId);
  }

  // The API provisions in the background; the seed waits so the environments are active.
  await new ProvisioningEngine({ providers: defaultProviders(), audit }).runDue();

  const seeded: OlympSeedStore[] = [];
  for (const [index, storeId] of storeIds.entries()) {
    const slug = OLYMP_STORES[index]?.slug ?? '';
    seeded.push(
      await runInScope({ kind: 'organization', organizationId }, async () => {
        const [environment] = await db
          .select()
          .from(schema.environment)
          .where(
            sql`${schema.environment.store_id} = ${storeId} and ${schema.environment.type} = 'production'`,
          )
          .limit(1);
        if (!environment) throw new Error(`Store ${slug} has no production environment.`);
        if (environment.status !== 'active') {
          throw new Error(`Environment of ${slug} is ${environment.status}, not active.`);
        }
        await db
          .update(schema.apiKey)
          .set({ status: 'revoked', revoked_at: new Date() })
          .where(
            sql`${schema.apiKey.environment_id} = ${environment.id} and ${schema.apiKey.name} = ${OLYMP_SEED_KEY_NAME} and ${schema.apiKey.status} <> 'revoked'`,
          );
        const generated = generateToken('secret', 'live');
        await db.insert(schema.apiKey).values({
          id: newId(),
          organization_id: organizationId,
          store_id: storeId,
          environment_id: environment.id,
          kind: 'secret',
          mode: 'live',
          name: OLYMP_SEED_KEY_NAME,
          description: 'Local seed of the Olymp Sport storefront',
          token_prefix: 'sk_live_',
          token_hint: generated.hint,
          secret_hash: hashToken(generated.token, input.pepper.secret),
          hash_key_id: input.pepper.id,
          created_by_type: 'user',
          created_by_id: input.userId,
        });
        return {
          slug,
          environmentId: environment.id,
          hostLabel: `${environment.slug}.${environment.region_code}`,
          secretKey: generated.token,
        };
      }),
    );
  }
  return seeded;
}
