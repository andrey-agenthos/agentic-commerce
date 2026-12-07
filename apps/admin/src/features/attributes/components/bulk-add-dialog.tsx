import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { attributeValueBulkCreate } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Textarea, useToast } from '../../../shared/ui';
import { attributesMessages as m } from '../lib/messages';
import { errorText } from './impact';

type Parsed = {
  name: string;
  hex: string | undefined;
  status: 'new' | 'exists' | 'repeated' | 'too_long' | 'no_color';
};

const HEX = /\s+(#[0-9a-f]{3,8})$/i;

/** One value per line or comma-separated; swatch lines may end in `#HEX` (F06 §12.3.2). */
export function parseBulk(
  text: string,
  options: { swatch: boolean; existing: ReadonlySet<string> },
): Parsed[] {
  const seen = new Set<string>();
  return text
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line): Parsed => {
      const match = options.swatch ? HEX.exec(line) : null;
      const name = (match ? line.slice(0, match.index) : line).trim();
      const hex = match?.[1]?.toUpperCase();
      const key = name.toLowerCase();
      let status: Parsed['status'] = 'new';
      if (name.length > 255) status = 'too_long';
      else if (options.existing.has(key)) status = 'exists';
      else if (seen.has(key)) status = 'repeated';
      else if (options.swatch && hex === undefined) status = 'no_color';
      seen.add(key);
      return { name, hex, status };
    });
}

const STATUS = {
  new: m.bulkAddDialog.statusNew,
  exists: m.bulkAddDialog.statusExists,
  repeated: m.bulkAddDialog.statusRepeated,
  too_long: m.bulkAddDialog.statusTooLong,
  no_color: m.bulkAddDialog.statusNoColor,
} as const;

type Props = {
  client: ApiClientOptions;
  attribute: string;
  swatch: boolean;
  existing: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
};

export function BulkAddDialog({
  client,
  attribute,
  swatch,
  existing,
  open,
  onOpenChange,
  onAdded,
}: Props) {
  const t = useT();
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = parseBulk(text, { swatch, existing });
  const addable = rows.filter((row) => row.status === 'new');

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await callOperation(client, attributeValueBulkCreate, {
        attribute,
        skip_existing: true,
        items: addable.map((row) => ({
          name: row.name,
          ...(row.hex ? { swatch_hex: row.hex } : {}),
        })),
      });
      toast.show({
        message: t(m.bulkAddDialog.done, {
          added: result.created.length,
          skipped: result.skipped.length,
        }),
      });
      setText('');
      onOpenChange(false);
      onAdded();
    } catch (caught) {
      setError(errorText(caught, t(m.bulkAddDialog.failed)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.bulkAddDialog.title)}
      variant="large"
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.impact.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={addable.length === 0 || busy}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.bulkAddDialog.submit, { count: addable.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.bulkAddDialog.label)}</span>
          <Textarea
            rows={6}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
          {swatch ? (
            <span className="text-muted-fg text-xs">{t(m.bulkAddDialog.swatchHint)}</span>
          ) : null}
        </label>
        {rows.length > 0 ? (
          <table className="w-full text-sm" aria-label={t(m.bulkAddDialog.preview)}>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.name}-${String(index)}`} className="border-border border-b">
                  <td className="py-1">{row.name}</td>
                  <td className="num py-1">{row.hex ?? ''}</td>
                  <td className={row.status === 'new' ? 'text-ok-fg py-1' : 'text-warn-fg py-1'}>
                    {t(STATUS[row.status])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {error ? (
          <p role="alert" className="text-bad-fg text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
