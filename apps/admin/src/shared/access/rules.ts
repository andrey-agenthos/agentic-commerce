// F25 BR-F25-10 / BR-F25-11: the one place that decides whether an action or field is hidden,
// disabled with a reason, or enabled. Pure, so every module's screens apply the same rules.
import { evaluatePermissionExpression, type PermissionExpression } from '@commerce/contracts';
import type { MessageDescriptor, MessageParams } from '../i18n';
import { accessMessages } from './messages';

/** Why an action is currently impossible (BR-F25-11); rendered as a tooltip and `aria-describedby`. */
export type DisabledReason = { message: MessageDescriptor; params?: MessageParams };

export type AccessRule = {
  /** Missing permission: the action is hidden (BR-F25-10). Omit when no permission applies. */
  permission?: PermissionExpression;
  /** `false` when a channel restriction excludes the entity: hidden (BR-F25-10). */
  channelAllowed?: boolean;
  /**
   * The plan's entitlement for the feature. Not entitled: hidden when there is no upgrade path,
   * disabled with "Not included in your plan" when there is one (BR-F25-10, BR-F25-02).
   */
  plan?: { entitled: boolean; upgradable: boolean };
  /**
   * Things that make the action impossible right now: entity state, plan limit reached,
   * dependency, environment restriction, pending operation (BR-F25-11). The user has the permission.
   */
  blockers?: readonly DisabledReason[];
};

export type AccessDecision =
  | { state: 'enabled' }
  | { state: 'hidden' }
  | { state: 'disabled'; reasons: readonly DisabledReason[] };

export const ENABLED: AccessDecision = { state: 'enabled' };
export const HIDDEN: AccessDecision = { state: 'hidden' };

/** Hide beats disable: what the user can never do is not shown, what they can do later is explained. */
export function decideAccess(
  rule: AccessRule,
  permissions: ReadonlySet<string> | readonly string[],
): AccessDecision {
  if (
    rule.permission !== undefined &&
    !evaluatePermissionExpression(rule.permission, permissions)
  ) {
    return HIDDEN;
  }
  if (rule.channelAllowed === false) return HIDDEN;
  const reasons: DisabledReason[] = [];
  if (rule.plan && !rule.plan.entitled) {
    if (!rule.plan.upgradable) return HIDDEN;
    reasons.push({ message: accessMessages.notInPlan });
  }
  reasons.push(...(rule.blockers ?? []));
  return reasons.length === 0 ? ENABLED : { state: 'disabled', reasons };
}

/** Read-only mode (BR-F25-12): a form is read-only unless the user holds its write permission. */
export function isReadOnly(
  writePermission: PermissionExpression,
  permissions: ReadonlySet<string> | readonly string[],
): boolean {
  return !evaluatePermissionExpression(writePermission, permissions);
}
