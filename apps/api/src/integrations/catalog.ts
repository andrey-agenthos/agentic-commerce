import {
  capabilitiesOf,
  IntegrationDefinitionSeedSchema,
  type IntegrationDefinitionSeed,
} from '@commerce/contracts';
import { db, runCrossEnv, schema, sql } from '@commerce/db';
import { z } from 'zod';
import commerce from './definitions/commerce.json' with { type: 'json' };
import finance from './definitions/finance.json' with { type: 'json' };
import messaging from './definitions/messaging.json' with { type: 'json' };
import operations from './definitions/operations.json' with { type: 'json' };
import payments from './definitions/payments.json' with { type: 'json' };
import shipping from './definitions/shipping.json' with { type: 'json' };
import tax from './definitions/tax.json' with { type: 'json' };

// F24.1 §5.1, §16: the catalog is code. The definition files in `definitions/` are the source of
// truth; the deploy (API startup) upserts them into `integration_definition`, a global table.

const FILES: readonly unknown[][] = [
  payments,
  shipping,
  tax,
  messaging,
  finance,
  operations,
  commerce,
];

/** Priority rank for the default catalog order: P0 first (§12.1 "Recommended"). */
const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2 };

/**
 * Parses and checks every definition file: the shape (`IntegrationDefinitionSeedSchema`), unique
 * keys, capabilities from the category registry, JSON Schemas Zod can compile, and the OAuth
 * `auth_config`. A mistake fails the process at startup and the unit test, not a merchant.
 */
export function loadDefinitions(files: readonly unknown[][] = FILES): IntegrationDefinitionSeed[] {
  const seen = new Set<string>();
  const out: IntegrationDefinitionSeed[] = [];
  for (const file of files) {
    for (const raw of file) {
      const definition = IntegrationDefinitionSeedSchema.parse(raw);
      const where = `definition "${definition.key}"`;
      if (seen.has(definition.key)) throw new Error(`${where} is declared twice.`);
      seen.add(definition.key);
      const allowed = new Set(capabilitiesOf(definition.category));
      for (const capability of definition.capabilities) {
        if (!allowed.has(capability)) {
          throw new Error(
            `${where}: capability "${capability}" is not a ${definition.category} capability.`,
          );
        }
      }
      if (definition.provider_type === 'app' && !definition.app_identifier) {
        throw new Error(`${where}: an app definition needs app_identifier.`);
      }
      if (definition.auth_type === 'oauth2' && definition.auth_config['type'] !== 'oauth2') {
        throw new Error(`${where}: oauth2 needs an auth_config of type oauth2.`);
      }
      if (definition.supports_test_mode === (definition.test_mode_strategy === 'none')) {
        throw new Error(`${where}: supports_test_mode and test_mode_strategy disagree.`);
      }
      for (const schemaName of ['credentials_schema', 'settings_schema'] as const) {
        const json = definition[schemaName];
        if (Object.keys(json).length > 0) z.fromJSONSchema({ ...json, type: 'object' } as never);
      }
      out.push(definition);
    }
  }
  return out.map((definition, index) => ({
    ...definition,
    sort: (PRIORITY_RANK[definition.catalog_priority ?? 'P2'] ?? 2) * 1000 + index,
  }));
}

/** Upserts the catalog; returns the number of definitions. Idempotent; connections keep pointing at their row. */
export function seedIntegrationDefinitions(
  definitions: readonly IntegrationDefinitionSeed[] = loadDefinitions(),
): Promise<number> {
  return runCrossEnv('integration_definition_seed', async () => {
    for (const definition of definitions) {
      const values: typeof schema.integrationDefinition.$inferInsert = {
        key: definition.key,
        name: definition.name,
        vendor: definition.vendor,
        category: definition.category,
        secondary_categories: definition.secondary_categories,
        provider_type: definition.provider_type,
        app_identifier: definition.app_identifier ?? null,
        short_description: definition.short_description,
        description: definition.description,
        logo_url:
          definition.logo_url ??
          `https://assets.commerce.example/integrations/${definition.key}.svg`,
        website_url: definition.website_url ?? null,
        docs_url: definition.docs_url ?? null,
        support_url: definition.support_url ?? null,
        pricing_url: definition.pricing_url ?? null,
        regions: definition.regions,
        supported_countries: definition.supported_countries ?? null,
        supported_currencies: definition.supported_currencies ?? null,
        capabilities: definition.capabilities,
        auth_type: definition.auth_type,
        auth_config: definition.auth_config,
        credentials_schema: definition.credentials_schema,
        settings_schema: definition.settings_schema,
        streams: definition.streams,
        mapping_types: definition.mapping_types,
        inbound_webhook: definition.inbound_webhook ?? null,
        health_check: definition.health_check,
        rate_limit: definition.rate_limit ?? null,
        supports_test_mode: definition.supports_test_mode,
        test_mode_strategy: definition.test_mode_strategy,
        allow_multiple_connections: definition.allow_multiple_connections,
        is_channel_scoped: definition.is_channel_scoped,
        required_entitlement: definition.required_entitlement ?? null,
        release_stage: definition.release_stage,
        catalog_priority: definition.catalog_priority ?? null,
        definition_version: definition.definition_version,
        is_listed: definition.is_listed,
        sort: definition.sort,
      };
      await db
        .insert(schema.integrationDefinition)
        .values(values)
        .onConflictDoUpdate({
          target: schema.integrationDefinition.key,
          targetWhere: sql`environment_id is null`,
          set: { ...values, updated_at: new Date() },
        });
    }
    return definitions.length;
  });
}
