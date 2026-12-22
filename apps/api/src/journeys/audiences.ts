// F19.5 audiences behind the ports of the automations: which exist, who is in one now, and the
// customer conditions of entry filters and check steps. Runs inside the caller's environment scope.
import { AudienceDefinitionSchema, decodePublicId, type ConditionGroup } from '@commerce/contracts';
import {
  customerMatchesAudience,
  evaluateAudience,
  listAudienceCustomerIds,
} from '../automations/audiences.js';
import { and, db, eq, isNull, schema } from '@commerce/db';
import type { AudienceEntrySource, ConditionEvaluator } from './ports.js';

const audienceId = (ref: unknown): string | undefined =>
  typeof ref === 'string' ? decodePublicId('seg', ref) : undefined;

export class StoredAudiences implements AudienceEntrySource, ConditionEvaluator {
  constructor(private readonly now: () => Date) {}

  async exists(environmentId: string, ref: string): Promise<boolean> {
    const id = audienceId(ref);
    if (id === undefined) return false;
    const found = await db
      .select({ id: schema.segment.id })
      .from(schema.segment)
      .where(
        and(
          eq(schema.segment.environment_id, environmentId),
          eq(schema.segment.id, id),
          isNull(schema.segment.archived_at),
        ),
      );
    return found.length > 0;
  }

  currentMembers(environmentId: string, ref: string): Promise<string[]> {
    const id = audienceId(ref);
    return id === undefined
      ? Promise.resolve([])
      : listAudienceCustomerIds(environmentId, id, this.now());
  }

  /** The engine asks one leaf at a time; a rule outside the grammar is an error, not a "no". */
  async matches(
    environmentId: string,
    customerId: string,
    group: ConditionGroup,
  ): Promise<boolean> {
    const [leaf] = group.conditions;
    if (group.conditions.length === 1 && leaf?.type === 'segment') {
      const { operator, value } = leaf as { operator?: unknown; value?: unknown };
      let member = false;
      for (const ref of Array.isArray(value) ? value : []) {
        const id = audienceId(ref);
        member ||=
          id !== undefined &&
          (await customerMatchesAudience(environmentId, id, customerId, this.now()));
      }
      return operator === 'not_in' ? !member : member;
    }
    const definition = AudienceDefinitionSchema.parse({ version: 1, root: group });
    const matched = await evaluateAudience(definition, {
      now: this.now(),
      customerIds: [customerId],
    });
    return matched.has(customerId);
  }
}
