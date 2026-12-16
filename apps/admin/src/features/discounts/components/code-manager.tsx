import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  VOUCHER_CODE_STATES,
  voucherCodeAdd,
  voucherCodeBulkDeactivate,
  voucherCodeBulkDelete,
  voucherCodeExport,
  type Voucher,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  Select,
  StatusBadge,
  Textarea,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import type { Client } from '../api/search';
import { voucherCodesQuery, type CodeFilter } from '../api/voucher-queries';
import { downloadText } from '../lib/download';
import { voucherMessages as m } from '../lib/voucher-messages';
import { GenerateDialog, ImportDialog } from './code-dialogs';

const STATE_TONES: Record<(typeof VOUCHER_CODE_STATES)[number], StatusTone> = {
  available: 'ok',
  used_up: 'neutral',
  expired: 'neutral',
  inactive: 'warn',
  not_started: 'info',
};
const ALL = 'all';

type Props = {
  voucher: Voucher;
  client: Client;
  canWrite: boolean;
  canDelete: boolean;
  canExport: boolean;
  canImport: boolean;
  /** Pre-filtered to one batch from the Batches tab. */
  batchId: string;
};

/** The code manager of F13 §12.5: search, state filter, bulk actions, generate, import, export. */
export function CodeManager({
  voucher,
  client,
  canWrite,
  canDelete,
  canExport,
  canImport,
  batchId,
}: Props) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [state, setState] = useState<CodeFilter['state']>('');
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<'generate' | 'import' | 'add' | 'delete' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const debounced = useDebounced(search, 300);
  const query = useInfiniteQuery(
    voucherCodesQuery(client, voucher.id, { search: debounced, state, batchId }),
  );
  const codes = query.data?.pages.flatMap((page) => page.items) ?? [];
  const pageIds = codes.map((code) => code.id);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));

  const refresh = async () => {
    setSelected([]);
    await queryClient.invalidateQueries();
  };
  const fail = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first ? first.message : t(m.detail.actionFailed));
  };
  const bulk = async (operation: typeof voucherCodeBulkDeactivate) => {
    setProblem(null);
    try {
      const result = await callOperation(client, operation, { ids: selected.slice(0, 100) });
      const ok = result.results.filter((row) => row.ok).length;
      toast.show({
        message: t(m.codes.bulkDone, {
          ok: String(ok),
          failed: String(result.results.length - ok),
        }),
      });
      await refresh();
    } catch (error) {
      fail(error);
    }
  };
  const exportCodes = async () => {
    setProblem(null);
    try {
      const file = await callOperation(client, voucherCodeExport, {
        voucher_id: voucher.id,
        format: 'csv',
        ...(state === '' ? {} : { state: [state] }),
        ...(batchId === '' ? {} : { batch_id: batchId }),
      });
      downloadText(file.file_name, file.content, 'text/csv');
      toast.show({ message: t(m.codes.exported, { count: String(file.row_count) }) });
    } catch (error) {
      fail(error);
    }
  };

  return (
    <section aria-label={t(m.codes.title)} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label={t(m.codes.search)}
          placeholder={t(m.codes.search)}
          className="w-56"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
        <Select
          aria-label={t(m.codes.state)}
          value={state === '' ? ALL : state}
          onValueChange={(next) => {
            setState(next === ALL ? '' : (next as CodeFilter['state']));
          }}
          options={[
            { value: ALL, label: t(m.codes.allStates) },
            ...VOUCHER_CODE_STATES.map((value) => ({ value, label: t(m.codes.states[value]) })),
          ]}
        />
        <div className="ml-auto flex gap-2">
          {canWrite ? (
            <>
              <Button
                onClick={() => {
                  setDialog('add');
                }}
              >
                {t(m.codes.add)}
              </Button>
              <Button
                onClick={() => {
                  setDialog('generate');
                }}
              >
                {t(m.codes.generate)}
              </Button>
            </>
          ) : null}
          {canWrite && canImport ? (
            <Button
              onClick={() => {
                setDialog('import');
              }}
            >
              {t(m.codes.import)}
            </Button>
          ) : null}
          {canExport ? (
            <Button
              onClick={() => {
                void exportCodes();
              }}
            >
              {t(m.codes.export)}
            </Button>
          ) : null}
        </div>
      </div>
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {selected.length > 0 ? (
        <div className="glow-bulk-bar border-border flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="num">{t(m.codes.selected, { count: String(selected.length) })}</span>
          {canWrite ? (
            <Button
              size="sm"
              onClick={() => {
                void bulk(voucherCodeBulkDeactivate);
              }}
            >
              {t(m.codes.deactivate)}
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setDialog('delete');
              }}
            >
              {t(m.codes.deleteUnused)}
            </Button>
          ) : null}
        </div>
      ) : null}
      {query.isPending ? null : codes.length === 0 ? (
        <EmptyPanel title={t(m.codes.empty)} />
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-muted-fg text-xs">
            <tr className="border-border border-b">
              <th className="w-8 py-2">
                <Checkbox
                  aria-label={t(m.codes.selectAll)}
                  checked={allSelected}
                  onCheckedChange={(checked) => {
                    setSelected(checked ? pageIds.slice(0, 100) : []);
                  }}
                />
              </th>
              <th className="py-2">{t(m.codes.columns.code)}</th>
              <th className="py-2">{t(m.codes.columns.state)}</th>
              <th className="py-2">{t(m.codes.columns.uses)}</th>
              <th className="py-2">{t(m.codes.columns.assigned)}</th>
              <th className="py-2">{t(m.codes.columns.source)}</th>
              <th className="py-2">{t(m.codes.columns.expires)}</th>
              <th className="py-2">{t(m.codes.columns.lastUsed)}</th>
            </tr>
          </thead>
          <tbody>
            {codes.map((code) => (
              <tr key={code.id} className="border-border h-11 border-b">
                <td>
                  <Checkbox
                    aria-label={t(m.codes.select, { code: code.code })}
                    checked={selected.includes(code.id)}
                    onCheckedChange={(checked) => {
                      setSelected((current) =>
                        checked ? [...current, code.id] : current.filter((id) => id !== code.id),
                      );
                    }}
                  />
                </td>
                <td className="num">{code.code}</td>
                <td>
                  <StatusBadge tone={STATE_TONES[code.state]}>
                    {t(m.codes.states[code.state])}
                  </StatusBadge>
                </td>
                <td className="num">
                  {t(m.codes.uses, {
                    used: String(code.use_count),
                    max: code.max_uses === null ? t(m.codes.unlimited) : String(code.max_uses),
                  })}
                </td>
                <td>{code.assigned_email ?? code.assigned_customer_id ?? ''}</td>
                <td>{t(m.sources[code.issued_source])}</td>
                <td className="num">{code.expires_at ? format.dateTime(code.expires_at) : ''}</td>
                <td className="num">
                  {code.last_used_at ? format.dateTime(code.last_used_at) : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {query.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            disabled={query.isFetchingNextPage}
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t(m.codes.more)}
          </Button>
        </div>
      ) : null}
      <GenerateDialog
        open={dialog === 'generate'}
        onOpenChange={(open) => {
          setDialog(open ? 'generate' : null);
        }}
        voucherId={voucher.id}
        client={client}
        onDone={refresh}
      />
      <ImportDialog
        open={dialog === 'import'}
        onOpenChange={(open) => {
          setDialog(open ? 'import' : null);
        }}
        voucherId={voucher.id}
        client={client}
        onDone={refresh}
      />
      <AddCodesDialog
        open={dialog === 'add'}
        onOpenChange={(open) => {
          setDialog(open ? 'add' : null);
        }}
        voucherId={voucher.id}
        client={client}
        onDone={refresh}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t(m.codes.deleteTitle)}
        body={t(m.codes.deleteBody)}
        confirmLabel={t(m.codes.deleteUnused)}
        destructive
        onConfirm={() => {
          setDialog(null);
          void bulk(voucherCodeBulkDelete);
        }}
      />
    </section>
  );
}

/** Paste codes, one per line (≤ 100, `voucher_code.add`). */
function AddCodesDialog({
  open,
  onOpenChange,
  voucherId,
  client,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  voucherId: string;
  client: Client;
  onDone: () => Promise<void>;
}) {
  const t = useT();
  const toast = useToast();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codes = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const tooMany = codes.length > 100;

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await callOperation(client, voucherCodeAdd, {
        voucher_id: voucherId,
        codes: codes.map((code) => ({ code })),
      });
      toast.show({ message: t(m.add.done, { count: String(result.items.length) }) });
      setText('');
      onOpenChange(false);
      await onDone();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const code = (first?.details as { code?: string } | undefined)?.code;
      setProblem(first ? `${code ? `${code}: ` : ''}${first.message}` : t(m.detail.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.add.title)}
      footer={
        <Button
          variant="primary"
          disabled={busy || codes.length === 0 || tooMany}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.add.submit)}
        </Button>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(m.add.codes)}
        <Textarea
          className="num"
          rows={8}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </label>
      {tooMany ? (
        <p role="alert" className="text-bad-fg mt-2 text-sm">
          {t(m.add.tooMany)}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg mt-2 text-sm">
          {problem}
        </p>
      ) : null}
    </Dialog>
  );
}
