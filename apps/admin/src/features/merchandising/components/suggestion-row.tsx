import { RELATION_TYPE_VALUES, type ProductRelation } from '@commerce/contracts';
import type { KeyboardEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, Select, StatusBadge } from '../../../shared/ui';
import { merchandisingMessages } from '../lib/messages';
import { suggestionMessages as m } from '../lib/suggestion-messages';

const relations = merchandisingMessages.relations;
type RelationType = ProductRelation['relation_type'];

const move = (row: HTMLTableRowElement, step: 1 | -1) => {
  const rows = [...(row.closest('table')?.querySelectorAll<HTMLElement>('tr[data-link]') ?? [])];
  rows[rows.indexOf(row) + step]?.focus();
};

/** One link of the inbox. With the row in focus: j/k, a, r, space and e (§12.3). */
export function SuggestionRow({
  row,
  canWrite,
  busy,
  checked,
  onCheck,
  onApprove,
  onReject,
  onType,
  onEvidence,
}: {
  row: ProductRelation;
  canWrite: boolean;
  busy: boolean;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onApprove: () => void;
  onReject: () => void;
  onType: (type: RelationType) => void;
  onEvidence: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const names = { source: row.source_product.name, target: row.target_product.name };
  const waiting = row.status === 'suggested';
  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>) => {
    // Keys typed in a control of the row belong to that control.
    if (event.target !== event.currentTarget) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const act = canWrite && !busy;
    switch (event.key) {
      case 'j':
        move(event.currentTarget, 1);
        break;
      case 'k':
        move(event.currentTarget, -1);
        break;
      case 'e':
        onEvidence();
        break;
      case 'a':
        if (act && waiting) onApprove();
        break;
      case 'r':
        if (act) onReject();
        break;
      case ' ':
        if (canWrite) onCheck(!checked);
        break;
      default:
        return;
    }
    event.preventDefault();
  };
  return (
    <tr
      className="border-border hover:bg-subtle border-t"
      data-link={row.id}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      {canWrite ? (
        <td className="py-1.5">
          <Checkbox
            aria-label={t(m.select, names)}
            checked={checked}
            onCheckedChange={(value) => {
              onCheck(value);
            }}
          />
        </td>
      ) : null}
      <td className="py-1.5">{names.source}</td>
      <td className="py-1.5">{names.target}</td>
      <td className="py-1.5 pr-3">
        {canWrite && waiting ? (
          <Select
            aria-label={t(m.changeType, names)}
            value={row.relation_type}
            disabled={busy}
            onValueChange={(value) => {
              onType(value as RelationType);
            }}
            options={RELATION_TYPE_VALUES.filter(
              // Mined only (BR-F11-06): it stays on the rows that have it.
              (type) => type !== 'frequently_bought_together' || type === row.relation_type,
            ).map((type) => ({ value: type, label: t(relations.typeLabel[type]) }))}
          />
        ) : (
          t(relations.typeLabel[row.relation_type])
        )}
      </td>
      <td className="py-1.5">
        <span className="flex items-center gap-2">
          <StatusBadge tone={waiting ? 'warn' : 'neutral'}>
            {t(relations.originLabel[row.origin_detail])}
          </StatusBadge>
          <span className="num text-xs">{format.number(Number(row.score))}</span>
        </span>
        {row.conflicts.map((conflict) => (
          <span key={conflict} className="text-warn-fg block text-xs">
            {t(m.conflict[conflict])}
          </span>
        ))}
      </td>
      <td className="text-muted-fg py-1.5 text-xs">{format.relative(row.created_at)}</td>
      <td className="py-1.5">
        <span className="flex justify-end gap-2">
          <Button size="sm" aria-label={t(m.evidence.openFor, names)} onClick={onEvidence}>
            {t(m.evidence.open)}
          </Button>
          {canWrite && waiting ? (
            <Button size="sm" disabled={busy} onClick={onApprove}>
              {t(relations.approve)}
            </Button>
          ) : null}
          {canWrite ? (
            <Button size="sm" variant="danger-outline" disabled={busy} onClick={onReject}>
              {t(relations.reject)}
            </Button>
          ) : null}
        </span>
      </td>
    </tr>
  );
}
