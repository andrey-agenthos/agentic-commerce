import type { ApiClientOptions } from '@commerce/api-client';
import { useState } from 'react';
import { useAccess } from '../access';
import { useT } from '../i18n';
import { ConfirmDialog } from '../ui';
import type { AnyListDefinition, BulkActionDef, BulkRequest, ListRow } from './definition';
import { listMessages } from './messages';

const MAX_SYNC = 100;
/** BR-F25-06: typed confirmation above this many entities in production. */
const TYPED_CONFIRMATION_ABOVE = 10;

type BulkBarProps = {
  definition: AnyListDefinition;
  selectedIds: readonly string[];
  allMatching: boolean;
  /** Matching rows when the list reported a total; "select all matching" needs it. */
  totalMatching: number | undefined;
  pageFullySelected: boolean;
  pageRowCount: number;
  filterText: string | undefined;
  extra: Readonly<Record<string, unknown>> | undefined;
  /** The selected rows of the current page, for module dialogs. */
  rows: readonly ListRow[];
  search: string | undefined;
  channel: string | undefined;
  environmentType: string;
  api: ApiClientOptions;
  formatNumber: (value: number) => string;
  onSelectAllMatching: () => void;
  onClear: () => void;
  onDone: () => void;
};

type Notice = { tone: 'ok' | 'bad'; text: string };

/** Sticky bar for a selection: permission-filtered actions, "select all matching", confirmations (12.5). */
export function BulkBar({
  definition,
  selectedIds,
  allMatching,
  totalMatching,
  pageFullySelected,
  pageRowCount,
  filterText,
  extra,
  rows,
  search,
  channel,
  environmentType,
  api,
  formatNumber,
  onSelectAllMatching,
  onClear,
  onDone,
}: BulkBarProps) {
  const t = useT();
  const { can } = useAccess();
  const [pending, setPending] = useState<BulkActionDef | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialogAction, setDialogAction] = useState<BulkActionDef | null>(null);
  const actions = (definition.bulkActions ?? []).filter(
    (action) => can(action.permission) && !(allMatching && action.idsOnly),
  );
  const count = allMatching ? (totalMatching ?? selectedIds.length) : selectedIds.length;
  if (selectedIds.length === 0 && !allMatching) return notice ? <Status notice={notice} /> : null;

  const request: BulkRequest = allMatching
    ? { kind: 'all_matching', filter: filterText, search, channel, extra }
    : { kind: 'ids', ids: selectedIds };

  const run = async (action: BulkActionDef) => {
    const name = t(action.label);
    try {
      if (!action.run) return;
      const outcome = await action.run(request, { api });
      setNotice({
        tone: 'ok',
        text: t(outcome.status === 'job' ? listMessages.bulkJob : listMessages.bulkDone, {
          action: name,
        }),
      });
      onDone();
    } catch {
      setNotice({ tone: 'bad', text: t(listMessages.bulkFailed, { action: name }) });
    }
  };

  const typed =
    pending?.destructive === true &&
    environmentType === 'production' &&
    count > TYPED_CONFIRMATION_ABOVE;
  const showSelectAll =
    !allMatching &&
    pageFullySelected &&
    totalMatching !== undefined &&
    totalMatching > pageRowCount;

  return (
    <>
      <section
        aria-label={t(listMessages.bulkBar)}
        className="bg-inverse-bg text-inverse-fg glow-bulk-bar absolute bottom-16 left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg py-1.5 pr-2 pl-2 text-sm"
      >
        <span className="bg-accent glow-selected rounded-full px-2.5 py-0.5 text-xs font-medium text-white">
          {allMatching
            ? t(listMessages.allMatchingSelected, { count: formatNumber(count) })
            : t(listMessages.selected, { count: formatNumber(count) })}
        </span>
        {showSelectAll ? (
          <button type="button" className="underline" onClick={onSelectAllMatching}>
            {t(listMessages.selectAllMatching, { count: formatNumber(totalMatching) })}
          </button>
        ) : null}
        <span className="flex gap-1">
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              className={`rounded-md px-2.5 py-1 font-medium hover:bg-white/10 ${action.destructive ? 'text-bulk-danger' : ''}`}
              onClick={() => {
                setNotice(null);
                if (action.dialog) setDialogAction(action);
                else if (action.destructive) setPending(action);
                else void run(action);
              }}
            >
              {t(action.label)}
            </button>
          ))}
        </span>
        <button
          type="button"
          className="ml-2 rounded-md px-2 py-1 opacity-70 hover:bg-white/10 hover:opacity-100"
          onClick={onClear}
        >
          {t(listMessages.clearSelection)}
        </button>
        {notice ? <Status notice={notice} /> : null}
      </section>
      {dialogAction?.dialog
        ? dialogAction.dialog({
            request,
            rows,
            count,
            api,
            onClose: () => {
              setDialogAction(null);
            },
            onDone: () => {
              setDialogAction(null);
              onDone();
            },
          })
        : null}
      {pending ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPending(null);
          }}
          destructive
          title={t(listMessages.bulkConfirmTitle, { action: t(pending.label) })}
          body={
            allMatching
              ? t(listMessages.bulkConfirmBodyAll)
              : t(listMessages.bulkConfirmBody, { count: formatNumber(count) })
          }
          confirmLabel={t(pending.label)}
          {...(typed ? { typedPhrase: t(listMessages.deletePhrase) } : {})}
          onConfirm={() => {
            void run(pending);
          }}
        />
      ) : null}
    </>
  );
}

function Status({ notice }: { notice: Notice }) {
  return (
    <p
      role={notice.tone === 'bad' ? 'alert' : 'status'}
      className={`bg-bg border-border absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-lg border px-3 py-2 text-sm ${notice.tone === 'bad' ? 'text-bad-fg' : 'text-ok-fg'}`}
    >
      {notice.text}
    </p>
  );
}

export { MAX_SYNC };
