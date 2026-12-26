import { MAX_CATEGORY_DEPTH, type CategoryNode } from '@commerce/contracts';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import type { PickerOption } from '../../../shared/inputs';
import { Button, Checkbox, Dialog, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { useTreeActions } from '../hooks/use-categories';
import { categoryMessages as m } from '../lib/messages';
import { allRows, planMoves, refusalOf, topmost } from '../lib/tree';
import { CategoryPicker } from './category-picker';

/** §12.1.2: another parent for one or several categories. */
export function MoveDialog({
  nodes,
  ids,
  onClose,
  onMoved,
}: {
  nodes: readonly CategoryNode[];
  ids: readonly string[];
  onClose: () => void;
  onMoved: (parentId: string | null) => void;
}) {
  const t = useT();
  const fieldId = useId();
  const actions = useTreeActions();
  const rows = allRows(nodes);
  const moving = topmost(rows, new Set(ids));
  const names = moving.map((id) => rows.find(({ node }) => node.id === id)?.node.name ?? '');
  const [place, setPlace] = useState<'root' | 'under'>('under');
  const [parent, setParent] = useState<PickerOption | null>(null);
  const [position, setPosition] = useState<'first' | 'last'>('last');
  const [redirects, setRedirects] = useState(true);
  const [tried, setTried] = useState(false);
  const parentId = place === 'root' ? null : (parent?.id ?? null);
  const refusal = refusalOf(rows, moving, parentId);
  const missing = place === 'under' && parent === null;
  const subtree = rows
    .filter(({ node }) => moving.includes(node.id))
    .flatMap(({ node }) => [node, ...allRows(node.children).map((row) => row.node)]);
  const radio = (value: string, label: string) => (
    <label key={value} className="flex items-center gap-2 text-sm">
      <RadioGroupItem value={value} />
      {label}
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        moving.length === 1
          ? t(m.move.title, { name: names[0] ?? '' })
          : t(m.move.titleMany, { count: moving.length })
      }
      description={t(m.move.impact, { count: subtree.length })}
      footer={
        <>
          <Button onClick={onClose}>{t(m.detail.cancel)}</Button>
          <Button
            variant="primary"
            disabled={refusal !== null}
            onClick={() => {
              if (missing) {
                setTried(true);
                return;
              }
              const last = rows.filter((row) => row.parentId === parentId).length;
              const index = position === 'first' ? 0 : last;
              void actions.move(
                { ...planMoves(nodes, moving, { parentId, index }), names },
                redirects,
              );
              onMoved(parentId);
            }}
          >
            {t(m.move.submit)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <RadioGroup
          aria-label={t(m.move.target)}
          value={place}
          onValueChange={(value) => {
            setPlace(value === 'root' ? 'root' : 'under');
          }}
        >
          {radio('under', t(m.move.under))}
          {radio('root', t(m.move.root))}
        </RadioGroup>
        {place === 'under' ? (
          <CategoryPicker
            label={t(m.move.parent)}
            value={parent}
            onChange={setParent}
            allowed={(id) => refusalOf(rows, moving, id) === null}
          />
        ) : null}
        {missing && tried ? (
          <p role="alert" className="text-bad-fg text-xs">
            {t(m.move.pickParent)}
          </p>
        ) : null}
        {refusal === null ? null : (
          <p role="alert" className="text-bad-fg text-xs">
            {refusal === 'cycle' ? t(m.move.cycle) : t(m.move.depth, { max: MAX_CATEGORY_DEPTH })}
          </p>
        )}
        <RadioGroup
          aria-label={t(m.move.position)}
          value={position}
          onValueChange={(value) => {
            setPosition(value === 'first' ? 'first' : 'last');
          }}
        >
          {radio('first', t(m.move.first))}
          {radio('last', t(m.move.last))}
        </RadioGroup>
        {subtree.some((node) => node.is_visible) ? (
          <div className="flex items-center gap-2 text-sm">
            <Checkbox id={fieldId} checked={redirects} onCheckedChange={setRedirects} />
            <label htmlFor={fieldId}>{t(m.move.redirects)}</label>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
