// What the automations module needs from others. Audiences and their rules belong to F19.5 (the
// segment code); until it is bound, nobody is in any audience.
import type { ConditionGroup } from '@commerce/contracts';

export interface AudienceEntrySource {
  /** Whether the audience exists, for validation. `id` is the id written in the definition. */
  exists(environmentId: string, audienceId: string): Promise<boolean>;
  /** Customer ids (raw uuids) in the audience now, for `include_current_members` at publish. */
  currentMembers(environmentId: string, audienceId: string): Promise<string[]>;
}

export class NoAudiences implements AudienceEntrySource {
  exists(): Promise<boolean> {
    return Promise.resolve(false);
  }
  currentMembers(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

/**
 * Evaluates the segment-grammar leaves of a condition that are not about the trigger, `segment`
 * included (F19.5).
 */
export interface ConditionEvaluator {
  matches(environmentId: string, customerId: string, group: ConditionGroup): Promise<boolean>;
}

export class NoConditionEvaluator implements ConditionEvaluator {
  matches(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
