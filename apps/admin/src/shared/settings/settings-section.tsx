import { useId, type ReactNode } from 'react';
import { cn } from '../ui';

type SettingsSectionProps = {
  title: string;
  /** One or two plain sentences: what this group of settings changes, and for whom. */
  description?: ReactNode;
  /** The title above the card, for a narrow column (next to a preview). */
  stacked?: boolean;
  /** Rows (`SettingsRow`), divided by hairlines inside one card. */
  children: ReactNode;
};

/** A titled group of settings: name and explanation on the left, one card with rows on the right. */
export function SettingsSection({
  title,
  description,
  stacked = false,
  children,
}: SettingsSectionProps) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn('grid gap-x-8 gap-y-3', !stacked && 'lg:grid-cols-[260px_minmax(0,1fr)]')}
    >
      <div className={cn('flex flex-col gap-1', !stacked && 'lg:pt-5')}>
        <h2 id={id} className="text-sm font-medium">
          {title}
        </h2>
        {description === undefined ? null : (
          <div className="text-muted-fg flex flex-col gap-2 text-xs leading-relaxed">
            {description}
          </div>
        )}
      </div>
      <div className="surface-card divide-border min-w-0 divide-y">{children}</div>
    </section>
  );
}

/** One row of a section card; `columns` lays its fields out side by side where there is room. */
export function SettingsRow({
  children,
  columns = 1,
  className,
}: {
  children: ReactNode;
  columns?: 1 | 2 | 3;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'grid gap-4 p-5',
        columns === 2 && 'sm:grid-cols-2',
        columns === 3 && 'sm:grid-cols-3',
        className,
      )}
    >
      {children}
    </div>
  );
}
