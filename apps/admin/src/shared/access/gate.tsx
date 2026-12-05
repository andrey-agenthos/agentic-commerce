import { useId, type ReactNode } from 'react';
import { useT } from '../i18n';
import { useAccess } from './access-provider';
import type { AccessRule } from './rules';

/** What a disabled control spreads onto itself: focusable, explained, and not activatable. */
export type GateControlProps = {
  'aria-disabled'?: true;
  'aria-describedby'?: string;
  title?: string;
};

type GateProps = {
  rule: AccessRule;
  /** Called only when the action is shown. When `disabled`, the control must ignore activation. */
  children: (state: { disabled: boolean; controlProps: GateControlProps }) => ReactNode;
};

/**
 * Hide an action the user can never take, explain one they cannot take right now (BR-F25-10/11).
 * The control stays focusable (`aria-disabled`, not `disabled`) so the reason is reachable by keyboard.
 */
export function Gate({ rule, children }: GateProps) {
  const t = useT();
  const { decide } = useAccess();
  const reasonId = useId();
  const decision = decide(rule);
  if (decision.state === 'hidden') return null;
  if (decision.state === 'enabled') return children({ disabled: false, controlProps: {} });
  const text = decision.reasons.map((reason) => t(reason.message, reason.params)).join(' ');
  return (
    <>
      {children({
        disabled: true,
        controlProps: { 'aria-disabled': true, 'aria-describedby': reasonId, title: text },
      })}
      <span id={reasonId} className="sr-only">
        {text}
      </span>
    </>
  );
}
