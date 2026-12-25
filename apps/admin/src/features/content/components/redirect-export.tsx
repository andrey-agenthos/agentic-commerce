import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  REDIRECT_EXPORT_FORMAT_VALUES,
  urlRedirectExportEdge,
  type RedirectEdgeExport,
} from '@commerce/contracts';
import { useState } from 'react';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Select } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';
import { downloadText, exportRedirects } from './redirect-import';

const m = contentMessages.redirects.exporting;
type Format = 'csv' | (typeof REDIRECT_EXPORT_FORMAT_VALUES)[number];

/**
 * The redirects as a file (F21 §12.7): every rule as CSV, or the ones that apply in a channel now
 * in the syntax of a server or platform in front of the shop (`url_redirect.export_edge`).
 */
export function RedirectExportDialog({
  client,
  channels,
  canExportEdge,
  onClose,
}: {
  client: ApiClientOptions;
  channels: readonly { id: string; name: string }[];
  /** `exports:run`; without it only the CSV is offered. */
  canExportEdge: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const [format, setFormat] = useState<Format>('csv');
  const [channel, setChannel] = useState(channels[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<RedirectEdgeExport | null>(null);

  const run = async () => {
    setBusy(true);
    setFailed(false);
    setResult(null);
    try {
      if (format === 'csv') {
        downloadText('redirects.csv', await exportRedirects(client));
        onClose();
        return;
      }
      const file = await callOperation(client, urlRedirectExportEdge, {
        format,
        ...(channel === '' ? {} : { channel }),
      });
      downloadText(file.filename, file.content, file.content_type);
      setResult(file);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const formats: Format[] = canExportEdge ? ['csv', ...REDIRECT_EXPORT_FORMAT_VALUES] : ['csv'];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.title)}
    >
      <div className="flex flex-col gap-4">
        <Field
          id="redirect-export-format"
          label={t(m.format)}
          hint={t(format === 'csv' ? m.csvHint : m.edgeHint)}
        >
          <Select
            id="redirect-export-format"
            value={format}
            onValueChange={(value) => {
              setFormat(value as Format);
              setResult(null);
            }}
            options={formats.map((value) => ({ value, label: t(m.formats[value]) }))}
          />
        </Field>
        {format !== 'csv' && channels.length > 1 ? (
          <Field id="redirect-export-channel" label={t(m.channel)}>
            <Select
              id="redirect-export-channel"
              value={channel}
              onValueChange={(value) => {
                setChannel(value);
                setResult(null);
              }}
              options={channels.map(({ id, name }) => ({ value: id, label: name }))}
            />
          </Field>
        ) : null}
        {result ? (
          <div role="status" className="flex flex-col gap-2 text-sm">
            <p>{t(m.done, { count: result.rules, file: result.filename })}</p>
            {result.truncated ? <p>{t(m.truncated)}</p> : null}
            {result.skipped.length > 0 ? (
              <>
                <p>{t(m.skipped, { count: result.skipped.length })}</p>
                <ul className="max-h-40 overflow-y-auto">
                  {result.skipped.map((row) => (
                    <li key={row.id}>
                      <span className="num">{row.source_path}</span> {t(m.reasons[row.reason])}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}
        {failed ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(contentMessages.redirects.exportFailed)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            {t(m.close)}
          </Button>
          <Button type="button" variant="primary" disabled={busy} onClick={() => void run()}>
            {t(m.run)}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
