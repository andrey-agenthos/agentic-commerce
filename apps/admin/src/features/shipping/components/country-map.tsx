import type { Country } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Button, cn } from '../../../shared/ui';
import { MAP_COLUMNS, TILES } from '../lib/tile-map';
import { shippingMessages as m } from '../lib/messages';

type CountryMapProps = {
  countries: readonly Country[];
  selected: readonly string[];
  onToggle: (code: string) => void;
  disabled?: boolean;
};

/**
 * Map preview of the selected countries (F17 §12.2): a tile-grid cartogram, one tile per country,
 * selected tiles filled. Clicking a tile adds or removes the country.
 */
export function CountryMap({ countries, selected, onToggle, disabled = false }: CountryMapProps) {
  const t = useT();
  const chosen = new Set(selected);
  const known = new Map(countries.map((country) => [country.code, country.name]));
  return (
    <div className="flex flex-col gap-1">
      <div
        role="group"
        aria-label={t(m.map.label)}
        className="grid gap-0.5"
        style={{ gridTemplateColumns: `repeat(${String(MAP_COLUMNS)}, minmax(0, 1fr))` }}
      >
        {TILES.map((tile) => {
          const isSelected = chosen.has(tile.code);
          const name = known.get(tile.code) ?? tile.code;
          return (
            <Button
              key={tile.code}
              size="sm"
              variant="ghost"
              disabled={disabled || (known.size > 0 && !known.has(tile.code))}
              aria-label={t(m.map.toggle, { country: name })}
              aria-pressed={isSelected}
              className={cn(
                'num h-6 min-w-0 rounded-sm px-0 text-[10px]',
                isSelected ? 'bg-accent text-accent-fg' : 'bg-subtle text-muted-fg',
              )}
              style={{ gridColumn: tile.column + 1, gridRow: tile.row + 1 }}
              onClick={() => {
                onToggle(tile.code);
              }}
            >
              {tile.code}
            </Button>
          );
        })}
      </div>
      <p className="text-muted-fg text-xs">{t(m.map.hint)}</p>
    </div>
  );
}
