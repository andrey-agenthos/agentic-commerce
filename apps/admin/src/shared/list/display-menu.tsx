import { SlidersHorizontal } from 'lucide-react';
import { useT } from '../i18n';
import { Button } from '../ui';
import { ColumnChooser } from './column-chooser';
import type { AnyListDefinition } from './definition';
import type { Density } from './list-table';
import { listMessages } from './messages';

type DisplayMenuProps = {
  definition: AnyListDefinition;
  visibleColumns: readonly string[];
  density: Density;
  onColumns: (columns: string[]) => void;
  onDensity: (density: Density) => void;
};

const DENSITIES: readonly { value: Density; label: typeof listMessages.densityCompact }[] = [
  { value: 'compact', label: listMessages.densityCompact },
  { value: 'comfortable', label: listMessages.densityComfortable },
];

/** "Display": the columns of the table and the row density in one popover (design README §2, row 2). */
export function DisplayMenu({
  definition,
  visibleColumns,
  density,
  onColumns,
  onDensity,
}: DisplayMenuProps) {
  const t = useT();
  return (
    <ColumnChooser
      definition={definition}
      visible={visibleColumns}
      onChange={onColumns}
      trigger={
        <Button
          size="sm"
          variant="secondary"
          aria-label={t(listMessages.display)}
          title={t(listMessages.display)}
        >
          <SlidersHorizontal aria-hidden="true" className="size-3.5" />
        </Button>
      }
      header={
        <div role="group" aria-label={t(listMessages.density)} className="flex flex-col gap-1">
          <span className="text-muted-fg text-xs font-medium">{t(listMessages.density)}</span>
          <div className="bg-subtle flex gap-0.5 rounded-md p-0.5">
            {DENSITIES.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={density === option.value}
                className="text-muted-fg aria-pressed:bg-bg aria-pressed:text-fg h-6 flex-1 rounded-sm text-xs font-medium aria-pressed:shadow-[var(--lift)]"
                onClick={() => {
                  onDensity(option.value);
                }}
              >
                {t(option.label)}
              </button>
            ))}
          </div>
          <span className="text-muted-fg mt-2 text-xs font-medium">{t(listMessages.columns)}</span>
        </div>
      }
    />
  );
}
