import {
  ApiError,
  assertExpectedVersion,
  automationError,
  encodePublicId,
  type personGet,
  type personSetTestProfile,
  type personUpdateAttributes,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { AutomationDependencies, CustomerSummary } from './ports.js';
import { presentPerson } from './present.js';
import { ensureProfile, ensureSettings, findProfile } from './store.js';
import { attributeValueProblem } from './validation.js';

// F19 §9.2 person profile reads and attribute writes (slice F19.1).

/** BR-F14-06: deleted, merged and erased customers are read-only. */
function assertEditable(customer: CustomerSummary): void {
  if (customer.status !== 'active' && customer.status !== 'disabled') {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { reason: 'customer_not_editable', status: customer.status },
    });
  }
}

export function personHandlers(deps: AutomationDependencies) {
  return {
    get: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await deps.customers.find(environment.id, input.id);
      return presentPerson(customer, await findProfile(customer.id));
    }) satisfies OperationHandler<typeof personGet>,

    updateAttributes: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      const customer = await deps.customers.find(environment.id, input.id);
      assertEditable(customer);
      const set = input.set ?? {};
      const unset = new Set(input.unset ?? []);
      for (const [key, value] of Object.entries(set)) if (value === null) unset.add(key);
      const keys = [...new Set([...Object.keys(set), ...unset])];
      // BR-F19-07: computed traits are written by the trait engine only.
      for (const key of keys) {
        if (key === 'traits' || key.startsWith('traits.')) {
          throw invalid(key === 'traits' ? 'traits' : key, 'read_only');
        }
      }
      const definitions = keys.length
        ? await db
            .select()
            .from(schema.customerAttributeDefinition)
            .where(inArray(schema.customerAttributeDefinition.key, keys))
        : [];
      const byKey = new Map(definitions.map((row) => [row.key, row]));
      for (const key of keys) {
        const definition = byKey.get(key);
        if (!definition) throw invalid(`set.${key}`, 'unknown_attribute');
        if (definition.status === 'archived') throw invalid(`set.${key}`, 'archived_attribute');
      }
      for (const [key, value] of Object.entries(set)) {
        if (value === null) continue;
        const definition = byKey.get(key);
        if (!definition) continue;
        const problem = attributeValueProblem(definition, value);
        if (problem) {
          throw automationError('ATTRIBUTE_TYPE_MISMATCH', `set.${key}`, {
            reason: problem,
            expected: definition.data_type,
          });
        }
      }
      const before = await ensureProfile(environment.id, customer, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      const attributes: Record<string, unknown> = Object.fromEntries(
        Object.entries(before.attributes).filter(([key]) => !unset.has(key)),
      );
      const changes: Record<string, [unknown, unknown]> = {};
      const publicChanges: Record<string, [unknown, unknown]> = {};
      const record = (key: string, from: unknown, to: unknown) => {
        if (JSON.stringify(from ?? null) === JSON.stringify(to ?? null)) return;
        changes[`custom.${key}`] = [from ?? null, to ?? null];
        if (!byKey.get(key)?.is_pii) publicChanges[`custom.${key}`] = [from ?? null, to ?? null];
      };
      for (const key of unset) {
        record(key, before.attributes[key], null);
      }
      for (const [key, value] of Object.entries(set)) {
        if (value === null) continue;
        record(key, attributes[key], value);
        attributes[key] = value;
      }
      if (Object.keys(changes).length === 0) return presentPerson(customer, before);
      const [row] = await db
        .update(schema.customerProfile)
        .set({ attributes, version: sql`${schema.customerProfile.version} + 1` })
        .where(eq(schema.customerProfile.customer_id, customer.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      const customerId = encodePublicId('cus', customer.id);
      await writeAudit(deps.audit, context, {
        operation: 'person.update_attributes',
        action: 'update',
        resource: { type: 'customer_profile', id: customer.id },
        // PII attribute values stay out of the audit trail; their keys are listed.
        context: { changed: Object.keys(changes) },
      });
      await emit(context, 'profile.updated', customer.id, {
        customer_id: customerId,
        changes: publicChanges,
      });
      return presentPerson(customer, row);
    }) satisfies OperationHandler<typeof personUpdateAttributes>,

    setTestProfile: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await deps.customers.find(environment.id, input.id);
      assertEditable(customer);
      const before = await ensureProfile(environment.id, customer, { lock: true });
      if (before.is_test_profile === input.is_test_profile) return presentPerson(customer, before);
      const [row] = await db
        .update(schema.customerProfile)
        .set({
          is_test_profile: input.is_test_profile,
          version: sql`${schema.customerProfile.version} + 1`,
        })
        .where(eq(schema.customerProfile.customer_id, customer.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'person.set_test_profile',
        action: 'update',
        resource: { type: 'customer_profile', id: customer.id },
        before: { is_test_profile: before.is_test_profile },
        after: { is_test_profile: row.is_test_profile },
      });
      return presentPerson(customer, row);
    }) satisfies OperationHandler<typeof personSetTestProfile>,
  };
}
