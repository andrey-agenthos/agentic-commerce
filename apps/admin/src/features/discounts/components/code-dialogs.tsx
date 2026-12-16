import { ApiRequestError, callOperation } from '@commerce/api-client';
import { CODE_CHARSETS, voucherCodeGenerate, voucherCodeImport } from '@commerce/contracts';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select, Textarea, useToast } from '../../../shared/ui';
import type { Client } from '../api/search';
import { generationPreview, parseCsvPreview, type GenerateValues } from '../lib/voucher-form';
import { voucherMessages as m } from '../lib/voucher-messages';
import { Labeled } from './section';

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  voucherId: string;
  client: Client;
  onDone: () => Promise<void>;
};

const errorText = (error: unknown, fallback: string) => {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first ? first.message : fallback;
};
const upper = (value: string) => value.toUpperCase().replace(/[^A-Z0-9_#-]/g, '');

/** Generate codes with a live sample and the code-space check (F13 §12.5, §8.9). */
export function GenerateDialog({ open, onOpenChange, voucherId, client, onDone }: DialogProps) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const [values, setValues] = useState<GenerateValues>({
    quantity: 100,
    pattern: '',
    prefix: '',
    suffix: '',
    length: 8,
    charset: 'crockford32',
  });
  const [maxUses, setMaxUses] = useState('1');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The sample is derived from the inputs; a fixed seed keeps render pure.
  const preview = generationPreview(values, () => 0.37);
  const set = (patch: Partial<GenerateValues>) => {
    setValues((current) => ({ ...current, ...patch }));
  };
  const valid =
    Number.isInteger(values.quantity) &&
    values.quantity >= 1 &&
    values.quantity <= 100_000 &&
    preview.safe;

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const pattern = values.pattern.trim();
      const batch = await callOperation(client, voucherCodeGenerate, {
        voucher_id: voucherId,
        quantity: values.quantity,
        charset: values.charset,
        ...(pattern === ''
          ? {
              length: values.length,
              ...(values.prefix === '' ? {} : { prefix: values.prefix }),
              ...(values.suffix === '' ? {} : { suffix: values.suffix }),
            }
          : { pattern }),
        ...(maxUses.trim() === '' ? {} : { max_uses: Number.parseInt(maxUses, 10) }),
      });
      toast.show({
        message:
          batch.status === 'completed'
            ? t(m.generate.done, { count: String(batch.created_count) })
            : t(m.generate.started, { count: String(batch.requested_count) }),
      });
      onOpenChange(false);
      await onDone();
    } catch (error) {
      setProblem(errorText(error, t(m.detail.actionFailed)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.generate.title)}
      footer={
        <Button
          variant="primary"
          disabled={busy || !valid}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.generate.submit)}
        </Button>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Labeled id="generate-quantity" label={t(m.generate.quantity)}>
          <Input
            id="generate-quantity"
            className="num"
            inputMode="numeric"
            value={String(values.quantity)}
            onChange={(event) => {
              set({ quantity: Number.parseInt(event.target.value || '0', 10) });
            }}
          />
        </Labeled>
        <Labeled id="generate-max-uses" label={t(m.generate.maxUses)}>
          <Input
            id="generate-max-uses"
            className="num"
            inputMode="numeric"
            value={maxUses}
            onChange={(event) => {
              setMaxUses(event.target.value.replace(/\D/g, ''));
            }}
          />
        </Labeled>
        <div className="col-span-2">
          <Labeled
            id="generate-pattern"
            label={t(m.generate.pattern)}
            hint={t(m.generate.patternHint)}
          >
            <Input
              id="generate-pattern"
              className="num"
              value={values.pattern}
              onChange={(event) => {
                set({ pattern: upper(event.target.value) });
              }}
            />
          </Labeled>
        </div>
        {values.pattern.trim() === '' ? (
          <>
            <Labeled id="generate-prefix" label={t(m.generate.prefix)}>
              <Input
                id="generate-prefix"
                className="num"
                value={values.prefix}
                onChange={(event) => {
                  set({ prefix: upper(event.target.value).replace(/#/g, '') });
                }}
              />
            </Labeled>
            <Labeled id="generate-suffix" label={t(m.generate.suffix)}>
              <Input
                id="generate-suffix"
                className="num"
                value={values.suffix}
                onChange={(event) => {
                  set({ suffix: upper(event.target.value).replace(/#/g, '') });
                }}
              />
            </Labeled>
            <Labeled id="generate-length" label={t(m.generate.length)}>
              <Input
                id="generate-length"
                className="num"
                inputMode="numeric"
                value={String(values.length)}
                onChange={(event) => {
                  set({ length: Math.min(32, Number.parseInt(event.target.value || '0', 10)) });
                }}
              />
            </Labeled>
          </>
        ) : null}
        <Labeled id="generate-charset" label={t(m.generate.charset)}>
          <Select
            id="generate-charset"
            value={values.charset}
            onValueChange={(next) => {
              set({ charset: next as GenerateValues['charset'] });
            }}
            options={CODE_CHARSETS.map((value) => ({
              value,
              label: t(m.generate.charsets[value]),
            }))}
          />
        </Labeled>
      </div>
      <div className="mt-3 flex flex-col gap-1 text-sm">
        <p className="num">{t(m.generate.sample, { code: preview.sample })}</p>
        <p className="text-muted-fg num">
          {t(m.generate.space, { count: format.number(preview.space) })}
        </p>
        {preview.safe ? null : (
          <p role="alert" className="text-bad-fg">
            {t(m.generate.tooSmall)}
          </p>
        )}
        {values.quantity > 1000 ? <p className="text-muted-fg">{t(m.generate.async)}</p> : null}
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Import codes from pasted CSV with a preview of the first rows (F13 §12.5 import). */
export function ImportDialog({ open, onOpenChange, voucherId, client, onDone }: DialogProps) {
  const t = useT();
  const toast = useToast();
  const [csv, setCsv] = useState('');
  const [failOnDuplicate, setFailOnDuplicate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const preview = parseCsvPreview(csv, 5);

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, voucherCodeImport, {
        voucher_id: voucherId,
        csv,
        mode: failOnDuplicate ? 'fail_on_duplicate' : 'skip_duplicates',
      });
      toast.show({ message: t(m.import.started) });
      setCsv('');
      onOpenChange(false);
      await onDone();
    } catch (error) {
      setProblem(errorText(error, t(m.detail.actionFailed)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      variant="large"
      title={t(m.import.title)}
      footer={
        <Button
          variant="primary"
          disabled={busy || !preview.hasCode || preview.total === 0}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.import.submit)}
        </Button>
      }
    >
      <Labeled id="import-csv" label={t(m.import.csv)} hint={t(m.import.csvHint)}>
        <Textarea
          id="import-csv"
          className="num"
          rows={8}
          value={csv}
          onChange={(event) => {
            setCsv(event.target.value);
          }}
        />
      </Labeled>
      {csv.trim() !== '' && !preview.hasCode ? (
        <p role="alert" className="text-bad-fg mt-2 text-sm">
          {t(m.import.missingCode)}
        </p>
      ) : null}
      {preview.hasCode && preview.rows.length > 0 ? (
        <table
          aria-label={t(m.import.preview, { count: String(preview.rows.length) })}
          className="mt-3 w-full text-left text-xs"
        >
          <thead className="text-muted-fg">
            <tr>
              {preview.header.map((cell) => (
                <th key={cell} className="py-1">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) => (
              <tr key={row.join(',')} className="border-border border-t">
                {preview.header.map((cell, index) => (
                  <td key={cell} className="num py-1">
                    {row[index] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <label className="mt-3 flex items-center gap-2 text-sm">
        <Checkbox checked={failOnDuplicate} onCheckedChange={setFailOnDuplicate} />
        {t(m.import.failOnDuplicate)}
      </label>
      {problem ? (
        <p role="alert" className="text-bad-fg mt-2 text-sm">
          {problem}
        </p>
      ) : null}
    </Dialog>
  );
}
