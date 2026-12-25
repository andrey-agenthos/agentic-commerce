import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { urlRedirectBulkCreate, urlRedirectList, type UrlRedirect } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { contentMessages as m } from '../lib/messages';
import { parseRedirectCsv, redirectsToCsv, type RedirectCsv } from '../lib/redirect-csv';

const BATCH = 100;

type Refused = { line: number; source: string; message: string };
type Totals = { created: number; updated: number; skipped: number; failed: number };

/**
 * F21.14 part 1: the CSV import of §12.7 until the F23 wizard exists. The file is read in the
 * browser, previewed with the rows that cannot be read, and sent in batches of 100 to
 * `url_redirect.bulk_create` with `origin = import`.
 */
export function RedirectImportDialog({
  client,
  onDone,
  onClose,
}: {
  client: ApiClientOptions;
  onDone: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [parsed, setParsed] = useState<RedirectCsv | null>(null);
  const [onConflict, setOnConflict] = useState<'skip' | 'update'>('skip');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [refused, setRefused] = useState<Refused[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (csv: RedirectCsv) => {
    const sum: Totals = { created: 0, updated: 0, skipped: 0, failed: 0 };
    const rejected: Refused[] = [];
    setProblem(null);
    setProgress({ done: 0, total: csv.rows.length });
    try {
      for (let start = 0; start < csv.rows.length; start += BATCH) {
        const batch = csv.rows.slice(start, start + BATCH);
        const { results } = await callOperation(client, urlRedirectBulkCreate, {
          items: batch.map((row) => row.item),
          on_conflict: onConflict,
          origin: 'import',
        });
        for (const result of results) {
          sum[result.status] += 1;
          const row = batch[result.index];
          if (result.error && row) {
            rejected.push({
              line: row.line,
              source: row.item.source_path,
              message: result.error.message,
            });
          }
        }
        setProgress({ done: start + batch.length, total: csv.rows.length });
      }
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.redirects.form.failed));
    }
    setTotals(sum);
    setRefused(rejected);
    setProgress(null);
    await onDone();
  };

  const busy = progress !== null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={t(m.redirects.import.title)}
    >
      <div className="flex flex-col gap-4" data-testid="redirect-import">
        <div className="flex flex-col gap-1">
          <label htmlFor="redirect-import-file" className="text-sm font-medium">
            {t(m.redirects.import.file)}
          </label>
          <Input
            id="redirect-import-file"
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              setTotals(null);
              setRefused([]);
              if (!file) return;
              void file.text().then((text) => {
                setParsed(parseRedirectCsv(text));
              });
            }}
          />
          <p className="text-muted-fg text-sm">{t(m.redirects.import.help)}</p>
        </div>
        {parsed ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-medium">
              {t(m.redirects.import.summary, {
                rows: parsed.rows.length,
                problems: parsed.problems.length,
              })}
            </p>
            {parsed.problems.length > 0 ? (
              <ul className="text-bad-fg max-h-32 overflow-auto">
                {parsed.problems.map((item) => (
                  <li key={item.line}>
                    {t(m.redirects.import.problem, { line: item.line, reason: item.reason })}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-col gap-2 text-sm">
          <span className="font-medium">{t(m.redirects.import.existing)}</span>
          <RadioGroup
            value={onConflict}
            onValueChange={(value) => {
              setOnConflict(value === 'update' ? 'update' : 'skip');
            }}
          >
            <label className="flex items-center gap-2">
              <RadioGroupItem value="skip" disabled={busy} />
              {t(m.redirects.import.skip)}
            </label>
            <label className="flex items-center gap-2">
              <RadioGroupItem value="update" disabled={busy} />
              {t(m.redirects.import.update)}
            </label>
          </RadioGroup>
        </div>
        {progress ? (
          <p className="text-sm" role="status">
            {t(m.redirects.import.running, progress)}
          </p>
        ) : null}
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {totals ? (
          <div className="flex flex-col gap-1 text-sm" data-testid="redirect-import-result">
            <p className="font-medium">{t(m.redirects.import.done, totals)}</p>
            {refused.length > 0 ? (
              <ul className="text-bad-fg max-h-40 overflow-auto">
                {refused.map((item) => (
                  <li key={item.line}>{t(m.redirects.import.refused, item)}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={onClose}>
            {t(m.redirects.import.close)}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={busy || !parsed || parsed.rows.length === 0 || totals !== null}
            onClick={() => {
              if (parsed) void run(parsed);
            }}
          >
            {t(m.redirects.import.run)}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Every redirect of the environment, page by page, for the CSV export. */
export async function exportRedirects(client: ApiClientOptions): Promise<string> {
  const all: UrlRedirect[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await callOperation(client, urlRedirectList, {
      first: 100,
      ...(after ? { after } : {}),
    });
    all.push(...page.items);
    if (!page.page_info.has_next_page || !page.page_info.end_cursor) break;
    after = page.page_info.end_cursor;
  }
  return redirectsToCsv(all);
}

/** Hands text to the browser as a file download (client side, nothing is sent anywhere). */
export function downloadText(filename: string, text: string, type = 'text/csv'): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
