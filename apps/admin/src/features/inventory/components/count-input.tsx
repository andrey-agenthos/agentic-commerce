import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { Button, Input } from '../../../shared/ui';
import { wholeNumber } from '../lib/paste-lines';
import { stocktakeMessages as m } from '../lib/stocktake-messages';

/** A count with − and +; what is typed is reported as soon as it is a whole number. */
export function CountInput({
  name,
  value,
  onCount,
  takeFocus = false,
}: {
  name: string;
  value: number | null;
  onCount: (quantity: number) => void;
  takeFocus?: boolean;
}) {
  const t = useT();
  /** The text while the field is being typed in; else the saved count shows. */
  const [text, setText] = useState<string | null>(null);
  const step = (by: number) => {
    setText(null);
    onCount(Math.max((value ?? 0) + by, 0));
  };
  return (
    <div className="flex items-center gap-1">
      <Button
        size="icon"
        aria-label={t(m.counting.less, { name })}
        disabled={value === null || value === 0}
        onClick={() => {
          step(-1);
        }}
      >
        <Minus aria-hidden="true" className="size-4" />
      </Button>
      <div className="w-20">
        <Input
          // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: the scan that opens this field asks for its count
          autoFocus={takeFocus}
          inputMode="numeric"
          autoComplete="off"
          className="num text-center"
          aria-label={t(m.counting.countOf, { name })}
          value={text ?? (value === null ? '' : String(value))}
          onChange={(event) => {
            setText(event.target.value);
            const quantity = wholeNumber(event.target.value);
            if (quantity !== undefined) onCount(quantity);
          }}
          onFocus={(event) => {
            event.target.select();
          }}
          onBlur={() => {
            setText(null);
          }}
        />
      </div>
      <Button
        size="icon"
        aria-label={t(m.counting.more, { name })}
        onClick={() => {
          step(1);
        }}
      >
        <Plus aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}
