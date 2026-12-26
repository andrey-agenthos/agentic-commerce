import { callOperation } from '@commerce/api-client';
import {
  categoryBulkDelete,
  categoryDelete,
  type CATEGORY_CHILDREN_STRATEGIES,
  type CATEGORY_PRODUCTS_STRATEGIES,
  type CategoryNode,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import type { PickerOption } from '../../../shared/inputs';
import { Button, Checkbox, Dialog, RadioGroup, RadioGroupItem, useToast } from '../../../shared/ui';
import { useCategoryAccess } from '../hooks/use-categories';
import { problemText } from '../lib/errors';
import { categoryMessages as m } from '../lib/messages';
import { allRows, topmost } from '../lib/tree';
import { CategoryPicker } from './category-picker';

type Children = (typeof CATEGORY_CHILDREN_STRATEGIES)[number];
type Products = (typeof CATEGORY_PRODUCTS_STRATEGIES)[number];

/** §12.1.3: what happens to the subcategories and the products, and what the delete changes. */
export function DeleteDialog({
  nodes,
  ids,
  onClose,
  onDelete,
  onDeleted,
}: {
  nodes: readonly CategoryNode[];
  ids: readonly string[];
  onClose: () => void;
  /** Before the tree reloads: `gone` says which categories no longer exist. */
  onDelete: (gone: (id: string) => boolean) => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const fieldId = useId();
  const queryClient = useQueryClient();
  const { client, environmentId, allowed } = useCategoryAccess();
  const rows = allRows(nodes);
  const [children, setChildren] = useState<Children>('move_to_parent');
  const [products, setProducts] = useState<Products>('reassign_to_parent');
  const [target, setTarget] = useState<PickerOption | null>(null);
  const [redirects, setRedirects] = useState(true);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // With their subcategories only the topmost need a delete; otherwise each one does, deepest first.
  const deleting =
    children === 'delete_subtree'
      ? topmost(rows, new Set(ids))
      : rows
          .filter(({ node }) => ids.includes(node.id))
          .map(({ node }) => node.id)
          .reverse();
  const chosen = rows.filter(({ node }) => ids.includes(node.id));
  const single = chosen.length === 1 ? chosen[0] : undefined;
  const hasChildren = chosen.some(({ node }) => node.children.length > 0);
  const atRoot = chosen.every(({ parentId }) => parentId === null);
  const missing = products === 'reassign_to' && target === null;
  const isGone = (id: string) =>
    ids.includes(id) ||
    (children === 'delete_subtree' &&
      chosen.some(({ node }) => allRows(node.children).some((row) => row.node.id === id)));
  const strategies = {
    children_strategy: children,
    products_strategy: products,
    ...(products === 'reassign_to' && target ? { reassign_to_id: target.id } : {}),
  };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment and the strategies scope the key
  const impact = useQuery({
    queryKey: [
      'category.delete',
      environmentId,
      deleting,
      children,
      products,
      products === 'reassign_to' ? target?.id : null,
    ],
    enabled: !missing && !busy,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const total = { categories: 0, products: 0, memberships: 0, pins: 0 };
      const references = [];
      for (const id of deleting) {
        const result = await callOperation(client, categoryDelete, {
          id,
          ...strategies,
          dry_run: true,
        });
        if ('bulk_operation_id' in result) continue;
        total.categories += result.categories_deleted;
        total.products += result.products_primary_reassigned;
        total.memberships += result.additional_memberships_removed;
        total.pins += result.pins_removed;
        references.push(...result.references);
      }
      return { total, references };
    },
  });
  const blocking = impact.data?.references.filter((reference) => reference.blocking) ?? [];
  const links = impact.data?.references.filter((reference) => !reference.blocking) ?? [];
  const canForce = allowed('discounts:write');

  async function submit() {
    setBusy(true);
    setProblem(null);
    const input = { ...strategies, create_redirects: redirects, ...(force ? { force } : {}) };
    try {
      if (single && deleting.length === 1) {
        const result = await callOperation(client, categoryDelete, {
          id: single.node.id,
          ...input,
        });
        toast.show({
          message:
            'bulk_operation_id' in result
              ? t(m.remove.later)
              : t(m.toast.deleted, { name: single.node.name }),
        });
      } else {
        const { results } = await callOperation(client, categoryBulkDelete, {
          ids: deleting,
          ...input,
        });
        const failed = results.filter((result) => result.errors.length > 0);
        const done = results.length - failed.length;
        toast.show({
          message:
            failed.length === 0
              ? t(m.remove.deletedMany, { count: done })
              : t(m.bulk.failed, {
                  failed: failed.length,
                  count: results.length,
                  message: failed[0]?.errors[0]?.message ?? '',
                }),
        });
      }
      onDelete(isGone);
      onDeleted();
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemText(error, t(m.detail.deleteFailed)));
      setBusy(false);
    }
  }

  const radio = (value: string, label: string) => (
    <label key={value} className="flex items-center gap-2 text-sm">
      <RadioGroupItem value={value} />
      {label}
    </label>
  );
  const referenceList = (items: typeof blocking) => (
    <ul className="list-disc pl-5">
      {items.map((reference) => (
        <li key={reference.id}>{reference.name ?? t(m.remove.unnamed)}</li>
      ))}
    </ul>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        single
          ? t(m.remove.title, { name: single.node.name })
          : t(m.remove.titleMany, { count: chosen.length })
      }
      footer={
        <>
          <Button onClick={onClose}>{t(m.detail.cancel)}</Button>
          <Button
            variant="danger"
            disabled={busy || missing || impact.isPending || (blocking.length > 0 && !force)}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.remove.submit)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {hasChildren ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-medium">{t(m.remove.children)}</legend>
            <RadioGroup
              aria-label={t(m.remove.children)}
              value={children}
              onValueChange={(value) => {
                setChildren(value as Children);
                setTarget(null);
              }}
            >
              {radio('move_to_parent', t(m.remove.childrenUp))}
              {radio('delete_subtree', t(m.remove.childrenDelete))}
            </RadioGroup>
          </fieldset>
        ) : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-medium">{t(m.remove.products)}</legend>
          <RadioGroup
            aria-label={t(m.remove.products)}
            value={products}
            onValueChange={(value) => {
              setProducts(value as Products);
            }}
          >
            {radio(
              'reassign_to_parent',
              t(atRoot ? m.remove.productsRoot : m.remove.productsParent),
            )}
            {radio('reassign_to', t(m.remove.productsOther))}
            {atRoot ? null : radio('clear', t(m.remove.productsClear))}
          </RadioGroup>
          {products === 'reassign_to' ? (
            <CategoryPicker
              label={t(m.remove.productsOtherPick)}
              value={target}
              onChange={setTarget}
              allowed={(id) => !isGone(id)}
            />
          ) : null}
        </fieldset>
        {missing ? null : impact.isPending ? (
          <p role="status" className="text-muted-fg">
            {t(m.remove.checking)}
          </p>
        ) : impact.isError ? (
          <p role="alert" className="text-bad-fg">
            {problemText(impact.error, t(m.remove.checkFailed))}
          </p>
        ) : (
          <p>
            {t(m.remove.impact, {
              categories: format.number(impact.data.total.categories),
              products: format.number(impact.data.total.products),
              memberships: format.number(impact.data.total.memberships),
              pins: format.number(impact.data.total.pins),
            })}
          </p>
        )}
        {blocking.length > 0 ? (
          <div role="alert" className="border-bad-dot flex flex-col gap-2 rounded-md border p-3">
            <p>{t(m.remove.blocked)}</p>
            {referenceList(blocking)}
            {canForce ? (
              <div className="flex items-center gap-2">
                <Checkbox id={`${fieldId}-force`} checked={force} onCheckedChange={setForce} />
                <label htmlFor={`${fieldId}-force`}>{t(m.remove.force)}</label>
              </div>
            ) : (
              <p className="text-muted-fg">{t(m.remove.forceDenied)}</p>
            )}
          </div>
        ) : null}
        {links.length > 0 ? (
          <div className="text-muted-fg flex flex-col gap-1">
            <p>{t(m.remove.links)}</p>
            {referenceList(links)}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <Checkbox
            id={`${fieldId}-redirects`}
            checked={redirects}
            onCheckedChange={setRedirects}
          />
          <label htmlFor={`${fieldId}-redirects`}>{t(m.remove.redirects)}</label>
        </div>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
