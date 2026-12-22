// The `condition` step (§8.7.3): `context` leaves read the cart or order as it is now; every other
// leaf of the segment grammar is asked of the audience engine.
import {
  ContextConditionSchema,
  type ConditionConfig,
  type ConditionGroup,
} from '@commerce/contracts';
import { matches, readPath } from '../filters.js';
import type { ConditionEvaluator } from '../ports.js';
import type { SubjectReader } from '../subjects.js';
import type { StepHandler } from './types.js';

export type ConditionSubject = {
  environmentId: string;
  customerId: string;
  /** `checkout`, `order` and `trigger`. */
  objects: Record<string, unknown>;
};

export async function evaluateGroup(
  evaluator: ConditionEvaluator,
  group: ConditionGroup,
  subject: ConditionSubject,
): Promise<boolean> {
  let result = group.op === 'and';
  for (const condition of group.conditions) {
    let holds: boolean;
    if (condition.type === 'group') {
      holds = await evaluateGroup(evaluator, condition as ConditionGroup, subject);
    } else if (condition.type === 'context') {
      const leaf = ContextConditionSchema.parse(condition);
      holds = matches(readPath(subject.objects, leaf.path), leaf.operator, leaf.value);
    } else {
      holds = await evaluator.matches(subject.environmentId, subject.customerId, {
        type: 'group',
        op: 'and',
        conditions: [condition],
      });
    }
    result = group.op === 'and' ? result && holds : result || holds;
  }
  return group.negate ? !result : result;
}

export function conditionStep(evaluator: ConditionEvaluator, subjects: SubjectReader): StepHandler {
  return async (input) => {
    const { conditions } = input.node.config as ConditionConfig;
    const subject = await subjects.read(input.organization_id, input.environment_id, input.context);
    const holds = await evaluateGroup(evaluator, conditions, {
      environmentId: input.environment_id,
      customerId: input.customer_id,
      objects: { ...subject.objects, trigger: input.context.trigger },
    });
    return { port: holds ? 'true' : 'false', output: { matched: holds } };
  };
}
