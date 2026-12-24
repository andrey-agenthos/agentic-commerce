import type { ReactNode } from 'react';
import { cn } from '../ui';

/** The column every settings page is laid out in: the same width and rhythm as the Settings page. */
export function SettingsPageBody({
  children,
  className,
  embedded = false,
}: {
  children: ReactNode;
  className?: string;
  /** Only the rhythm: width and padding come from the page around it. */
  embedded?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-8',
        !embedded && 'mx-auto max-w-[1120px] p-4 lg:gap-10 lg:p-6',
        className,
      )}
    >
      {children}
    </div>
  );
}
