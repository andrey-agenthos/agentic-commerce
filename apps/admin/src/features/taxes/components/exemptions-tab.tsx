import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  TAX_EXEMPTION_KINDS,
  TAX_EXEMPTION_REASONS,
  TAX_EXEMPTION_STATUSES,
  TAX_EXEMPTION_SUBJECTS,
  taxExemptionApprove,
  type TaxExemption,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { csvText, downloadCsv, toCsv } from '../../../shared/csv';
import { useT } from '../../../shared/i18n';
import { DataTable, DataTableBar, itemHandlers } from '../../../shared/list';
import { Button, Checkbox, EmptyPanel, ErrorPanel, Select } from '../../../shared/ui';
import { countriesQuery, exemptionsQuery, subjectNamesQuery, type Client } from '../api/queries';
import { problemText } from '../lib/errors';
import { exemptionMessages as m } from '../lib/exemption-messages';
import { isEditable } from '../lib/exemptions';
import { taxMessages } from '../lib/messages';
import { EXPIRING_DAYS, type TaxesSearch } from '../lib/search';
import { ExemptionStatus, Validity } from './exemption-cells';
import { RevokeDialog, revokeExemption } from './exemption-decisions';
import { ExemptionDialog } from './exemption-dialog';
import { ExemptionSheet } from './exemption-sheet';

type FilterKey = 'status' | 'kind' | 'reason' | 'subject' | 'expiring';

/** §12.5: the exemptions of customers and groups, their review and their certificates. */
export function ExemptionsTab({
  client,
  search,
  onSearchChange,
  canExempt,
  canReadCustomers,
}: {
  client: Client;
  search: TaxesSearch;
  onSearchChange: (patch: Partial<TaxesSearch>) => void;
  canExempt: boolean;
  /** Without it the names of the customers and groups stay unknown. */
  canReadCustomers: boolean;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [revoking, setRevoking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { status, kind, reason, subject, expiring } = search;
  const filtered = [status, kind, reason, subject, expiring].some((value) => value !== undefined);
  const query = useQuery(
    exemptionsQuery(client, {
      ...(status === undefined ? {} : { status: [status] }),
      ...(kind === undefined ? {} : { kind }),
      ...(reason === undefined ? {} : { reason: [reason] }),
      ...(subject === undefined ? {} : { subject_type: subject }),
      ...(expiring === undefined ? {} : { expiring_within_days: Number(expiring) }),
    }),
  );
  const rows = query.data?.items ?? [];
  const names = useQuery({
    ...subjectNamesQuery(
      client,
      rows.flatMap((row) => row.customer_id ?? []),
      rows.some((row) => row.customer_group_id !== null),
    ),
    enabled: canReadCustomers && rows.length > 0,
  }).data;
  const countries = useQuery(countriesQuery(client)).data?.items ?? [];
  const countryName = (code: string) =>
    countries.find((country) => country.code === code)?.name ?? code;
  const nameOf = (row: TaxExemption) =>
    names?.[row.customer_id ?? row.customer_group_id ?? ''] ??
    t(row.subject_type === 'customer' ? m.unknownCustomer : m.unknownGroup);
  const placesOf = (row: TaxExemption) =>
    row.countries.length === 0
      ? t(m.everywhere)
      : [...row.countries.map(countryName), ...row.subdivisions].join(', ');
  const selected = rows.filter((row) => selection.includes(row.id));
  const items = itemHandlers(search.item, onSearchChange);
  const opened = rows.find((row) => row.id === search.item);

  const filter = (
    key: FilterKey,
    label: string,
    any: string,
    options: readonly { value: string; label: string }[],
  ) => (
    <span className="w-44">
      <Select
        aria-label={label}
        value={search[key] ?? ''}
        onValueChange={(value) => {
          setSelection([]);
          onSearchChange({ [key]: value === '' ? undefined : value });
        }}
        options={[{ value: '', label: any }, ...options]}
      />
    </span>
  );

  /** Those in another state are left out, and counted; another refusal ends the run. */
  const bulk = async (from: TaxExemption['status'], action: (id: string) => Promise<unknown>) => {
    setBusy(true);
    setNotice(null);
    setProblem(null);
    const fitting = selected.filter((row) => row.status === from);
    let skipped = selected.length - fitting.length;
    let done = 0;
    try {
      for (const row of fitting) {
        try {
          await action(row.id);
          done += 1;
        } catch (error) {
          if (!(error instanceof ApiRequestError) || error.code !== 'STATE_TRANSITION') throw error;
          skipped += 1;
        }
      }
    } catch (error) {
      setProblem(problemText(error, t(taxMessages.failed)));
    }
    setNotice(
      [
        t(m.bulkDone, { count: done }),
        ...(skipped === 0 ? [] : [t(m.bulkSkipped, { count: skipped })]),
      ].join(' · '),
    );
    setSelection([]);
    await queryClient.invalidateQueries();
    setBusy(false);
  };

  const exportCsv = () => {
    const chosen = selected.length === 0 ? rows : selected;
    downloadCsv(
      'tax-exemptions.csv',
      toCsv([
        [
          'applies_to',
          'subject_type',
          'kind',
          'reason',
          'certificate_number',
          'countries',
          'subdivisions',
          'valid_from',
          'valid_until',
          'status',
        ],
        ...chosen.map((row) => [
          csvText(nameOf(row)),
          row.subject_type,
          row.kind,
          row.reason,
          csvText(row.certificate_number ?? ''),
          row.countries.join(' '),
          row.subdivisions.join(' '),
          row.valid_from,
          row.valid_until ?? '',
          row.status,
        ]),
      ]),
    );
  };

  return (
    <>
      <DataTableBar>
        {filter(
          'status',
          t(m.filters.status),
          t(m.filters.anyStatus),
          TAX_EXEMPTION_STATUSES.map((value) => ({ value, label: t(m.status[value]) })),
        )}
        {filter(
          'subject',
          t(m.filters.subject),
          t(m.filters.anySubject),
          TAX_EXEMPTION_SUBJECTS.map((value) => ({ value, label: t(m.subjects[value]) })),
        )}
        {filter(
          'reason',
          t(m.filters.reason),
          t(m.filters.anyReason),
          TAX_EXEMPTION_REASONS.map((value) => ({ value, label: t(m.reasons[value]) })),
        )}
        {filter(
          'kind',
          t(m.filters.kind),
          t(m.filters.anyKind),
          TAX_EXEMPTION_KINDS.map((value) => ({ value, label: t(m.kinds[value]) })),
        )}
        {filter(
          'expiring',
          t(m.filters.expiring),
          t(m.filters.anyTime),
          EXPIRING_DAYS.map((value) => ({ value, label: t(m.filters.within, { days: value }) })),
        )}
        <span className="ml-auto flex items-center gap-2">
          {canExempt && selected.length > 0 ? (
            <>
              <span>{t(m.selected, { count: selected.length })}</span>
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void bulk('pending_review', (id) =>
                    callOperation(client, taxExemptionApprove, { id }),
                  )
                }
              >
                {t(m.approve)}
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  setRevoking(true);
                }}
              >
                {t(m.revoke)}
              </Button>
            </>
          ) : null}
          <Button size="sm" disabled={rows.length === 0} onClick={exportCsv}>
            {t(m.exportCsv)}
          </Button>
        </span>
      </DataTableBar>
      {notice === null ? null : (
        <DataTableBar>
          <p role="status">{notice}</p>
        </DataTableBar>
      )}
      {problem === null ? null : (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      )}
      {query.isError ? (
        <div className="p-4">
          <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
        </div>
      ) : null}
      {query.data ? (
        <DataTable
          label={t(m.title)}
          count={rows.length}
          empty={
            filtered ? (
              <EmptyPanel title={t(m.emptyFiltered)} />
            ) : (
              <EmptyPanel title={t(m.empty)} body={t(m.emptyHint)} />
            )
          }
        >
          <thead>
            <tr>
              {canExempt ? (
                <th scope="col" className="w-8">
                  <span className="sr-only">{t(m.columns.select)}</span>
                </th>
              ) : null}
              <th scope="col">{t(m.columns.subject)}</th>
              <th scope="col">{t(m.columns.kind)}</th>
              <th scope="col">{t(m.columns.reason)}</th>
              <th scope="col">{t(m.columns.certificate)}</th>
              <th scope="col">{t(m.columns.where)}</th>
              <th scope="col">{t(m.columns.valid)}</th>
              <th scope="col">{t(m.columns.status)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                {canExempt ? (
                  <td>
                    <Checkbox
                      aria-label={t(m.selectRow, { name: nameOf(row) })}
                      checked={selection.includes(row.id)}
                      onCheckedChange={(checked) => {
                        setSelection(
                          checked
                            ? [...selection, row.id]
                            : selection.filter((id) => id !== row.id),
                        );
                      }}
                    />
                  </td>
                ) : null}
                <td>
                  <button
                    type="button"
                    className="text-left font-medium hover:underline"
                    onClick={() => {
                      items.onOpenItem(row.id);
                    }}
                  >
                    {nameOf(row)}
                  </button>
                  {row.subject_type === 'customer_group' ? (
                    <span className="text-muted-fg block text-xs">
                      {t(m.subjects.customer_group)}
                    </span>
                  ) : null}
                </td>
                <td>{t(m.kinds[row.kind])}</td>
                <td>{t(m.reasons[row.reason])}</td>
                <td className="num">{row.certificate_number}</td>
                <td>{placesOf(row)}</td>
                <td>
                  <Validity exemption={row} />
                </td>
                <td>
                  <ExemptionStatus exemption={row} />
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}

      {revoking ? (
        <RevokeDialog
          count={selected.length}
          onClose={() => {
            setRevoking(false);
          }}
          onConfirm={() => {
            setRevoking(false);
            void bulk('active', (id) => revokeExemption(client, id));
          }}
        />
      ) : null}
      {search.item === 'new' && canExempt ? (
        <ExemptionDialog
          client={client}
          exemption={null}
          onClose={items.onClose}
          onSaved={(row) => {
            items.onOpenItem(row.id);
          }}
        />
      ) : null}
      {search.item !== undefined && search.item !== 'new' ? (
        <ExemptionSheet
          key={search.item}
          client={client}
          id={search.item}
          name={opened ? nameOf(opened) : t(m.title)}
          canExempt={canExempt}
          onEdit={() => {
            items.onEdit(search.item ?? '');
          }}
          onClose={items.onClose}
        />
      ) : null}
      {opened && search.edit !== undefined && canExempt && isEditable(opened) ? (
        <ExemptionDialog
          key={`${opened.id}:${String(opened.version)}`}
          client={client}
          exemption={opened}
          onClose={items.onCloseForm}
          onSaved={items.onCloseForm}
        />
      ) : null}
    </>
  );
}
