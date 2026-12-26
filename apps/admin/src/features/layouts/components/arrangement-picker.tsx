import { useT } from '../../../shared/i18n';
import { Button, cn } from '../../../shared/ui';
import type { SectionActions } from '../lib/draft';
import { labelText } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';

type Option = SectionActions['layout_options'][number];

const cells = (areas: readonly string[]) =>
  areas.flatMap((row) => row.split(/\s+/)).filter((name) => name !== '.' && name !== '');
const cellsOf = (option: Option) => cells(option.areas['desktop'] ?? []);

/** The places of an arrangement as boxes, from its `areas.desktop` (§8.1). */
function Thumbnail({ areas }: { areas: readonly string[] }) {
  const names = [...new Set(cells(areas))];
  return (
    <span
      aria-hidden="true"
      className="grid h-12 w-20 gap-1"
      style={{
        gridTemplateAreas: areas.map((row) => `"${row}"`).join(' '),
        gridAutoColumns: '1fr',
        gridAutoRows: '1fr',
      }}
    >
      {names.map((name) => (
        <span key={name} className="bg-border-strong rounded-sm" style={{ gridArea: name }} />
      ))}
    </span>
  );
}

/** The arrangements a section can have, as thumbnails (F27 §12.3). */
export function ArrangementPicker({
  options,
  value,
  language,
  disabled,
  onChange,
}: {
  options: readonly Option[];
  value: string;
  language: string;
  disabled: boolean;
  onChange: (key: string) => void;
}) {
  const t = useT();
  // Pictures of a single box say nothing: those arrangements differ in the shop's code only.
  const drawn = options.some((option) => new Set(cellsOf(option)).size > 1);
  return (
    <div role="group" aria-label={t(m.section.layout)} className="flex flex-wrap gap-2">
      {options.map((option) => (
        <Button
          key={option.key}
          aria-pressed={option.key === value}
          disabled={disabled}
          className={cn(
            'font-normal',
            drawn ? 'h-auto flex-col gap-1.5 p-2' : 'min-w-16',
            option.key === value && 'border-accent glow-selected',
          )}
          onClick={() => {
            if (option.key !== value) onChange(option.key);
          }}
        >
          {drawn ? <Thumbnail areas={option.areas['desktop'] ?? []} /> : null}
          <span className={cn(drawn && 'text-xs')}>
            {labelText(option.label, language, option.key)}
          </span>
        </Button>
      ))}
    </div>
  );
}
