import type { ReactNode } from 'react';

/**
 * Content that opens and closes by its own height (§8.4.1). The stylesheet hides a closed fold
 * (`visibility`), so it takes no focus and screen readers skip it, while its fields keep what was
 * typed.
 */
export function Fold({
  open,
  id,
  className,
  children,
}: {
  open: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={className === undefined ? 'hc-fold' : `hc-fold ${className}`}
      data-open={open}
      id={id}
    >
      <div className="hc-fold-clip">
        <div className="hc-fold-content">{children}</div>
      </div>
    </div>
  );
}
