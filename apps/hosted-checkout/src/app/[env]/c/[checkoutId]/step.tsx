import type { ReactNode, Ref } from 'react';
import { CheckIcon } from '../../../../shared/ui/icons';
import { Fold } from '../../../../shared/ui/fold';

export type StepState = 'done' | 'open' | 'next';

/** One numbered step of the checkout (§8.4.1): open, finished with a summary, or not reached. */
export function Step({
  id,
  number,
  title,
  state,
  summary,
  edit,
  headingRef,
  children,
}: {
  id: string;
  number: number;
  title: string;
  state: StepState;
  /** What was entered, shown when the step is finished. */
  summary?: ReactNode;
  edit?: { text: string; label: string; disabled: boolean; onClick: () => void };
  headingRef: Ref<HTMLHeadingElement> | null;
  children: ReactNode;
}) {
  return (
    <section
      className="hc-step"
      data-state={state}
      aria-labelledby={`hc-${id}`}
      aria-current={state === 'open' ? 'step' : undefined}
    >
      <div className="hc-step-head">
        <span className="hc-badge" aria-hidden="true">
          <span>{number}</span>
          <CheckIcon />
        </span>
        <h2 id={`hc-${id}`} tabIndex={-1} ref={headingRef}>
          {title}
        </h2>
        {state === 'done' && edit !== undefined ? (
          <button
            type="button"
            className="hc-link"
            aria-label={edit.label}
            disabled={edit.disabled}
            onClick={edit.onClick}
          >
            {edit.text}
          </button>
        ) : null}
      </div>
      <Fold open={state === 'done'} className="hc-step-summary">
        {summary}
      </Fold>
      <Fold open={state === 'open'} className="hc-step-body">
        {children}
      </Fold>
    </section>
  );
}
