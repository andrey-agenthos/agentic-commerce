import { Plus } from 'lucide-react';
import { useRef } from 'react';
import { useT } from '../i18n';
import { Button, Input, Textarea, Tooltip, cn } from '../ui';
import { inputMessages as m } from './messages';

export type TemplateToken = {
  /** What goes into the text, braces included: `{yyyy}`. */
  token: string;
  /** Its plain name: "Year". */
  label: string;
  /** What it stands for, with an example, in the tooltip. */
  description: string;
};

type TokenFieldProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  tokens: readonly TemplateToken[];
  multiline?: boolean;
  disabled?: boolean;
  maxLength?: number;
  name?: string;
  onBlur?: () => void;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

/** Where to insert so that a cursor inside `{…}` does not split that token. */
function insertionPoint(text: string, position: number): number {
  const open = text.lastIndexOf('{', position - 1);
  const close = text.indexOf('}', position);
  const inside =
    position > 0 && open !== -1 && close !== -1 && !text.slice(open, position).includes('}');
  return inside ? close + 1 : position;
}

/**
 * A template text with its placeholders as buttons under it: a click puts the placeholder where the
 * cursor is (or was), so nobody has to know or type the code.
 */
export function TokenField({
  id,
  value,
  onChange,
  tokens,
  multiline = false,
  disabled = false,
  maxLength,
  name,
  onBlur,
  className,
  ...aria
}: TokenFieldProps) {
  const t = useT();
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  /** The last selection the user made; null until then, which means "at the end". */
  const selection = useRef<{ start: number; end: number } | null>(null);
  const remember = () => {
    const element = field.current;
    if (!element) return;
    selection.current = {
      start: element.selectionStart,
      end: element.selectionEnd,
    };
  };

  const insert = (token: string) => {
    const last = selection.current ?? { start: value.length, end: value.length };
    const start = insertionPoint(value, Math.min(last.start, value.length));
    const end = Math.max(start, insertionPoint(value, Math.min(last.end, value.length)));
    const caret = start + token.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    selection.current = { start: caret, end: caret };
    // After React has written the new value, so the caret lands behind the inserted token.
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(caret, caret);
    });
  };

  const shared = {
    id,
    ref: field,
    value,
    disabled,
    maxLength,
    name,
    onBlur,
    onSelect: remember,
    onKeyUp: remember,
    onClick: remember,
    spellCheck: false,
    autoComplete: 'off',
    ...aria,
  } as const;
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {multiline ? (
        <Textarea
          rows={2}
          {...shared}
          onChange={(event) => {
            onChange(event.target.value);
            remember();
          }}
        />
      ) : (
        <Input
          className="font-mono text-xs"
          {...shared}
          onChange={(event) => {
            onChange(event.target.value);
            remember();
          }}
        />
      )}
      {disabled ? null : (
        <div role="group" aria-label={t(m.tokenInsert)} className="flex flex-wrap gap-1.5">
          {tokens.map((item) => (
            <Tooltip key={item.token} content={item.description}>
              <Button
                size="sm"
                className="bg-subtle hover:border-fg h-6 gap-1 border-dashed px-2 text-xs font-normal"
                aria-label={t(m.tokenInsertOne, { label: item.label })}
                onClick={() => {
                  insert(item.token);
                }}
              >
                <Plus aria-hidden="true" className="text-muted-fg size-3" />
                {item.label}
              </Button>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}
