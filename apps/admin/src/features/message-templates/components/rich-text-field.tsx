import { CUSTOMER_DETAILS, type CustomerDetail, type RichText } from '@commerce/contracts';
import { useRef } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Textarea,
} from '../../../shared/ui';
import { builderMessages as m } from '../lib/builder-messages';
import {
  fallbacksOf,
  partsToText,
  textToParts,
  token,
  type Detail,
  type DetailLabels,
} from '../lib/rich-text';

type Props = {
  label: string;
  value: RichText;
  onChange: (value: RichText) => void;
  disabled: boolean;
  multiline?: boolean;
};

/** A text with personal details in it, each with what to write when we do not know it (§1.4). */
export function RichTextField({ label, value, onChange, disabled, multiline = false }: Props) {
  const t = useT();
  const field = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const labels: DetailLabels = {
    first_name: t(m.detail.first_name),
    last_name: t(m.detail.last_name),
    store_name: t(m.detail.store_name),
  };
  const text = partsToText(value, labels);
  const fallbacks = fallbacksOf(value);
  const change = (next: string, known = fallbacks) => {
    onChange(textToParts(next, labels, known));
  };
  const insert = (detail: Detail) => {
    const at = field.current?.selectionStart ?? text.length;
    const end = field.current?.selectionEnd ?? at;
    change(
      `${text.slice(0, at)}${token(detail, labels)}${text.slice(end)}`,
      detail === 'store_name'
        ? fallbacks
        : { ...fallbacks, [detail]: fallbacks[detail] ?? fallbackDefault(detail) },
    );
  };
  const fallbackDefault = (detail: CustomerDetail) =>
    detail === 'first_name' ? t(m.defaults.there) : '';
  const shared = {
    ref: field,
    'aria-label': label,
    disabled,
    value: text,
    onChange: (event: { target: { value: string } }) => {
      change(event.target.value);
    },
  };

  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {multiline ? <Textarea className="min-h-24" {...shared} /> : <Input {...shared} />}
      {disabled ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className="self-start">
              {t(m.detail.add)}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {([...CUSTOMER_DETAILS, 'store_name'] as const).map((detail) => (
              <DropdownMenuItem
                key={detail}
                onSelect={() => {
                  insert(detail);
                }}
              >
                {labels[detail]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {CUSTOMER_DETAILS.filter((detail) => fallbacks[detail] !== undefined).map((detail) => (
        <label key={detail} className="text-muted-fg flex flex-wrap items-center gap-2 text-xs">
          {t(m.detail.fallback, { detail: labels[detail] })}
          <Input
            className="w-40!"
            required
            maxLength={100}
            disabled={disabled}
            value={fallbacks[detail] ?? ''}
            onChange={(event) => {
              change(text, { ...fallbacks, [detail]: event.target.value });
            }}
          />
        </label>
      ))}
    </div>
  );
}
