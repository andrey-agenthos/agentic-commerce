import { MAX_ZONE_POSTAL_PATTERNS } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Textarea, cn } from '../../../shared/ui';
import { shippingMessages as m } from '../lib/messages';
import { patternProblem } from '../lib/zone-form';

const REMOVE_GLYPH = '×';

type PostalTagInputProps = {
  label: string;
  addLabel: string;
  patterns: readonly string[];
  onChange: (patterns: string[]) => void;
  /** Server or save-time messages by pattern index. */
  errors: Readonly<Record<number, string>>;
  disabled?: boolean;
};

/** Pattern tags (exact, `prefix*`, `start..end`, `re:`) with inline validation and Paste list. */
export function PostalTagInput({
  label,
  addLabel,
  patterns,
  onChange,
  errors,
  disabled = false,
}: PostalTagInputProps) {
  const t = useT();
  const [draft, setDraft] = useState('');
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const lines = pasted
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const overflow = patterns.length + lines.length > MAX_ZONE_POSTAL_PATTERNS;

  const add = () => {
    const text = draft.trim();
    if (text === '') return;
    if (!patterns.includes(text)) onChange([...patterns, text]);
    setDraft('');
  };
  const problems = patterns.map((pattern, index) => {
    const live = patternProblem(pattern);
    return errors[index] ?? (live ? t(m.problem[live]) : undefined);
  });
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {patterns.length > 0 ? (
        <ul className="flex flex-wrap gap-1">
          {patterns.map((pattern, index) => (
            <li
              key={pattern}
              className={cn(
                'num flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs',
                problems[index]
                  ? 'border-bad-dot bg-bad-bg text-bad-fg'
                  : 'border-border bg-subtle',
              )}
            >
              {pattern}
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                className="size-4 px-0"
                aria-label={t(m.row.removePattern, { pattern })}
                onClick={() => {
                  onChange(patterns.filter((_, at) => at !== index));
                }}
              >
                {REMOVE_GLYPH}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Input
          aria-label={addLabel}
          placeholder={t(m.row.addHint)}
          disabled={disabled}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            add();
          }}
        />
        <Button
          disabled={disabled}
          onClick={() => {
            setPasting(true);
          }}
        >
          {t(m.row.paste)}
        </Button>
      </div>
      {problems.map((problem, index) =>
        problem ? (
          <p key={patterns[index]} role="alert" className="text-bad-fg text-xs">
            {t(m.row.problemEntry, { pattern: patterns[index] ?? '', problem })}
          </p>
        ) : null,
      )}
      <Dialog
        open={pasting}
        onOpenChange={setPasting}
        title={t(m.row.pasteTitle)}
        description={t(m.row.pasteHelp)}
        footer={
          <>
            <Button
              onClick={() => {
                setPasting(false);
                setPasted('');
              }}
            >
              {t(m.row.pasteCancel)}
            </Button>
            <Button
              variant="primary"
              disabled={overflow || lines.length === 0}
              onClick={() => {
                onChange([...new Set([...patterns, ...lines])]);
                setPasting(false);
                setPasted('');
              }}
            >
              {t(m.row.pasteApply)}
            </Button>
          </>
        }
      >
        <Textarea
          rows={8}
          aria-label={t(m.row.pasteLabel)}
          value={pasted}
          onChange={(event) => {
            setPasted(event.target.value);
          }}
        />
        {overflow ? (
          <p role="alert" className="text-bad-fg mt-1 text-xs">
            {t(m.row.pasteTooMany, { max: MAX_ZONE_POSTAL_PATTERNS })}
          </p>
        ) : null}
      </Dialog>
    </div>
  );
}
