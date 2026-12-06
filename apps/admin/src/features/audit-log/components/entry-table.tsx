import type { AuditEntry } from '@commerce/contracts';
import { useFormat, useT } from '../../../shared/i18n';
import { StatusBadge, type StatusTone } from '../../../shared/ui';
import { auditMessages } from '../messages';

const OUTCOME_TONE: Record<AuditEntry['outcome'], StatusTone> = {
  success: 'ok',
  failure: 'bad',
  denied: 'warn',
};

type EntryTableProps = {
  entries: readonly AuditEntry[];
  onOpen: (entry: AuditEntry) => void;
  /** The History tab: no environment and IP columns. */
  compact?: boolean;
};

/** One row per audit entry (F02 12.16); the row opens the detail drawer. */
export function EntryTable({ entries, onOpen, compact = false }: EntryTableProps) {
  const t = useT();
  const format = useFormat();
  const columns = auditMessages.columns;
  return (
    <table aria-label={t(auditMessages.tableLabel)} className="w-full text-left text-sm">
      <thead className="text-muted-fg border-border border-b text-xs">
        <tr>
          <th scope="col" className="px-3 py-2 font-medium">
            {t(columns.time)}
          </th>
          <th scope="col" className="px-3 py-2 font-medium">
            {t(columns.actor)}
          </th>
          <th scope="col" className="px-3 py-2 font-medium">
            {t(columns.action)}
          </th>
          <th scope="col" className="px-3 py-2 font-medium">
            {t(columns.resource)}
          </th>
          {compact ? null : (
            <th scope="col" className="px-3 py-2 font-medium">
              {t(columns.environment)}
            </th>
          )}
          <th scope="col" className="px-3 py-2 font-medium">
            {t(columns.outcome)}
          </th>
          {compact ? null : (
            <th scope="col" className="px-3 py-2 font-medium">
              {t(columns.ip)}
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.id} className="border-border hover:bg-subtle border-b">
            <td className="num px-3 py-2 whitespace-nowrap">
              <button
                type="button"
                className="text-left underline-offset-2 hover:underline"
                title={entry.occurred_at}
                onClick={() => {
                  onOpen(entry);
                }}
              >
                {format.dateTime(entry.occurred_at)}
              </button>
            </td>
            <td className="px-3 py-2">
              <span>{entry.actor.display ?? entry.actor.type}</span>
              {entry.impersonation ? (
                <StatusBadge tone="info" className="ml-2">
                  {t(auditMessages.viaSupport, { user: entry.impersonation.user_id })}
                </StatusBadge>
              ) : null}
            </td>
            <td className="px-3 py-2">
              <code className="text-xs">{entry.operation}</code>
            </td>
            <td className="px-3 py-2">
              <span>{entry.resource.display ?? entry.resource.id ?? ''}</span>
              <span className="text-muted-fg ml-1 text-xs">{entry.resource.type}</span>
            </td>
            {compact ? null : (
              <td className="px-3 py-2">
                {entry.environment_id ? (
                  <code className="text-xs">{entry.environment_id}</code>
                ) : (
                  <span className="text-muted-fg">{t(auditMessages.orgLevel)}</span>
                )}
              </td>
            )}
            <td className="px-3 py-2">
              <StatusBadge tone={OUTCOME_TONE[entry.outcome]}>
                {t(auditMessages.outcomes[entry.outcome])}
              </StatusBadge>
            </td>
            {compact ? null : <td className="num px-3 py-2">{entry.ip ?? ''}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
