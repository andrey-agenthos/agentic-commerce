import { callOperation } from '@commerce/api-client';
import {
  categoryAssignProducts,
  categoryPinProducts,
  categoryUnassignProducts,
  categoryUnpinProducts,
  type Category,
  type CategoryProduct,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, GripVertical } from 'lucide-react';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { EntityPicker, useDebounced, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  RadioGroup,
  RadioGroupItem,
  StatusBadge,
  cn,
  useToast,
} from '../../../shared/ui';
import { categoryProductsQuery, productSearch } from '../api/queries';
import { useCategoryAccess } from '../hooks/use-categories';
import { problemText } from '../lib/errors';
import { categoryMessages as m } from '../lib/messages';
import { CategoryPicker } from './category-picker';

const STATUS_TONES = { draft: 'neutral', active: 'ok', archived: 'neutral' } as const;

/** The name of the subcategory a product comes through; null for the category itself. */
type ViaName = (product: CategoryProduct) => string | null;

/** §12.2.2: the products in storefront order, the pinned ones first. */
export function CategoryProducts({
  category,
  nameOf,
}: {
  category: Category;
  nameOf: (id: string) => string;
}) {
  const t = useT();
  const id = useId();
  const { client, canWrite, allowed } = useCategoryAccess();
  const [text, setText] = useState('');
  const search = useDebounced(text.trim(), 250);
  const [descendants, setDescendants] = useState(true);
  const [adding, setAdding] = useState(false);
  const products = useInfiniteQuery({
    ...categoryProductsQuery(client, { id: category.id, search, descendants }),
    enabled: allowed('products:read'),
  });
  if (!allowed('products:read')) {
    return <p className="text-muted-fg text-sm">{t(m.products.noAccess)}</p>;
  }
  const items = products.data?.pages.flatMap((page) => page.items) ?? [];
  const pinned = items.filter((item) => item.pinned_position !== null);
  const others = items.filter((item) => item.pinned_position === null);
  const canAssign = canWrite && allowed('products:write');
  const via: ViaName = (product) =>
    product.membership.via_category_id === category.id
      ? null
      : nameOf(product.membership.via_category_id);
  const list = { category, via, canPin: canWrite, canAssign };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-56">
          <Input
            type="search"
            aria-label={t(m.products.search)}
            placeholder={t(m.products.search)}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Checkbox id={id} checked={descendants} onCheckedChange={setDescendants} />
          <label htmlFor={id}>{t(m.products.descendants)}</label>
        </div>
        {canAssign ? (
          <Button
            className="ml-auto"
            onClick={() => {
              setAdding(true);
            }}
          >
            {t(m.products.assign)}
          </Button>
        ) : null}
      </div>
      {products.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.products.loadFailed)}
        </p>
      ) : products.isPending ? (
        <p role="status" className="text-muted-fg text-sm">
          {t(m.detail.loading)}
        </p>
      ) : items.length === 0 ? (
        <p className="text-muted-fg text-sm">
          {t(search === '' ? m.products.empty : m.products.noMatch)}
        </p>
      ) : (
        <>
          {pinned.length > 0 ? (
            <section className="flex flex-col gap-2">
              <div>
                <h3 className="text-sm font-medium">{t(m.products.pinned)}</h3>
                <p className="text-muted-fg text-xs">{t(m.products.pinnedHint)}</p>
              </div>
              <ProductRows {...list} label={t(m.products.pinned)} items={pinned} />
            </section>
          ) : null}
          {others.length > 0 ? (
            <section className="flex flex-col gap-2">
              {pinned.length > 0 ? (
                <h3 className="text-sm font-medium">{t(m.products.others)}</h3>
              ) : null}
              <ProductRows {...list} label={t(m.products.list)} items={others} />
            </section>
          ) : null}
          {products.hasNextPage ? (
            <Button
              className="self-start"
              disabled={products.isFetchingNextPage}
              onClick={() => {
                void products.fetchNextPage();
              }}
            >
              {t(m.products.more)}
            </Button>
          ) : null}
        </>
      )}
      {adding ? (
        <AssignDialog
          category={category}
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** Runs a change of the memberships or the pins, then reloads; a refusal shows as a toast. */
function useProductChange() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: async (change: () => Promise<unknown>, done?: string) => {
      setBusy(true);
      try {
        await change();
        await queryClient.invalidateQueries();
        if (done !== undefined) toast.show({ message: done });
        return true;
      } catch (error) {
        toast.show({ message: problemText(error, t(m.products.failed)) });
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

function ProductRows({
  category,
  items,
  label,
  via,
  canPin,
  canAssign,
}: {
  category: Category;
  items: readonly CategoryProduct[];
  label: string;
  via: ViaName;
  canPin: boolean;
  canAssign: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { client } = useCategoryAccess();
  const { busy, run } = useProductChange();
  const [dragged, setDragged] = useState<CategoryProduct | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [removing, setRemoving] = useState<CategoryProduct | null>(null);
  const id = category.id;

  const pin = (product: CategoryProduct, position: number) =>
    run(() =>
      callOperation(client, categoryPinProducts, {
        id,
        items: [{ product_id: product.id, position }],
      }),
    );
  const saved = (product: CategoryProduct) => t(m.products.saved, { name: product.name });

  return (
    <>
      <ul aria-label={label} className="border-border divide-border divide-y rounded-md border">
        {items.map((product) => {
          const through = via(product);
          const position = product.pinned_position;
          const sortable = canPin && position !== null;
          return (
            <li
              key={product.id}
              draggable={sortable}
              className={cn(
                'flex min-h-11 items-center gap-2 px-3 py-1.5 text-sm',
                over === product.id && 'glow-focus',
              )}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', product.name);
                setDragged(product);
              }}
              onDragEnd={() => {
                setDragged(null);
                setOver(null);
              }}
              onDragOver={(event) => {
                if (!dragged || position === null) return;
                event.preventDefault();
                if (over !== product.id) setOver(product.id);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragged && position !== null && dragged.id !== product.id) {
                  void pin(dragged, position);
                }
                setDragged(null);
                setOver(null);
              }}
            >
              {sortable ? (
                <GripVertical
                  aria-hidden="true"
                  className="text-muted-fg size-3.5 shrink-0 cursor-grab"
                />
              ) : null}
              {position === null ? null : (
                <span className="num text-muted-fg w-6 text-right text-xs">
                  {format.number(position)}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{product.name}</span>
              <span className="text-muted-fg text-xs">
                {through === null
                  ? t(product.membership.primary ? m.products.primary : m.products.additional)
                  : t(m.products.via, { name: through })}
              </span>
              <StatusBadge tone={STATUS_TONES[product.status]}>
                {t(m.products.status[product.status])}
              </StatusBadge>
              {canPin || canAssign ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={busy}
                      aria-label={t(m.products.actions, { name: product.name })}
                    >
                      <Ellipsis className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {canPin && position === null ? (
                      <DropdownMenuItem onSelect={() => void pin(product, 1)}>
                        {t(m.products.pin)}
                      </DropdownMenuItem>
                    ) : null}
                    {sortable ? (
                      <>
                        <DropdownMenuItem
                          disabled={position === 1}
                          onSelect={() => void pin(product, position - 1)}
                        >
                          {t(m.actions.up)}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={product.id === items.at(-1)?.id}
                          onSelect={() => void pin(product, position + 1)}
                        >
                          {t(m.actions.down)}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            void run(() =>
                              callOperation(client, categoryUnpinProducts, {
                                id,
                                product_ids: [product.id],
                              }),
                            )
                          }
                        >
                          {t(m.products.unpin)}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {canAssign && !(through === null && product.membership.primary) ? (
                      <DropdownMenuItem
                        onSelect={() =>
                          void run(
                            () =>
                              callOperation(client, categoryAssignProducts, {
                                id,
                                product_ids: [product.id],
                                mode: 'primary',
                              }),
                            saved(product),
                          )
                        }
                      >
                        {t(m.products.setPrimary)}
                      </DropdownMenuItem>
                    ) : null}
                    {canAssign ? (
                      <DropdownMenuItem
                        destructive={through === null}
                        disabled={through !== null}
                        onSelect={() => {
                          if (product.membership.primary) setRemoving(product);
                          else {
                            void run(
                              () =>
                                callOperation(client, categoryUnassignProducts, {
                                  id,
                                  product_ids: [product.id],
                                  mode: 'additional',
                                }),
                              saved(product),
                            );
                          }
                        }}
                      >
                        {through === null
                          ? t(m.products.remove)
                          : t(m.products.removeVia, { name: through })}
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </li>
          );
        })}
      </ul>
      {removing ? (
        <RemoveDialog
          category={category}
          product={removing}
          onClose={() => {
            setRemoving(null);
          }}
        />
      ) : null}
    </>
  );
}

/** Taking a product out of its main category: another one takes over, or none. */
function RemoveDialog({
  category,
  product,
  onClose,
}: {
  category: Category;
  product: CategoryProduct;
  onClose: () => void;
}) {
  const t = useT();
  const { client } = useCategoryAccess();
  const { busy, run } = useProductChange();
  const [target, setTarget] = useState<PickerOption | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.products.removeTitle, { name: product.name })}
      description={t(m.products.removeBody)}
      footer={
        <>
          <Button onClick={onClose}>{t(m.detail.cancel)}</Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run(
                () =>
                  target
                    ? callOperation(client, categoryAssignProducts, {
                        id: target.id,
                        product_ids: [product.id],
                        mode: 'primary',
                      })
                    : callOperation(client, categoryUnassignProducts, {
                        id: category.id,
                        product_ids: [product.id],
                        mode: 'primary_clear',
                      }),
                t(m.products.saved, { name: product.name }),
              ).then((done) => {
                if (done) onClose();
              });
            }}
          >
            {t(m.products.removeConfirm)}
          </Button>
        </>
      }
    >
      <CategoryPicker
        label={t(m.products.newPrimary)}
        value={target}
        onChange={setTarget}
        allowed={(id) => id !== category.id}
      />
    </Dialog>
  );
}

function AssignDialog({ category, onClose }: { category: Category; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const { client, environmentId } = useCategoryAccess();
  const { busy, run } = useProductChange();
  const [picked, setPicked] = useState<PickerOption[]>([]);
  const [mode, setMode] = useState<'primary' | 'additional'>('primary');
  const option = (value: typeof mode, label: string, hint: string) => (
    <label className="flex items-start gap-2 text-sm">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span>
        {label}
        <span className="text-muted-fg block text-xs">{hint}</span>
      </span>
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.products.assignTitle, { name: category.name })}
      footer={
        <>
          <Button onClick={onClose}>{t(m.detail.cancel)}</Button>
          <Button
            variant="primary"
            disabled={busy || picked.length === 0}
            onClick={() => {
              void run(async () => {
                const { updated, skipped } = await callOperation(client, categoryAssignProducts, {
                  id: category.id,
                  product_ids: picked.map((product) => product.id),
                  mode,
                });
                toast.show({
                  message:
                    skipped.length === 0
                      ? t(m.products.assigned, { count: updated.length })
                      : t(m.products.skipped, { count: updated.length, skipped: skipped.length }),
                });
              }).then((done) => {
                if (done) onClose();
              });
            }}
          >
            {t(m.products.assign)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <span aria-hidden="true" className="text-sm font-medium">
            {t(m.products.pick)}
          </span>
          <EntityPicker
            multiple
            label={t(m.products.pick)}
            placeholder={t(m.products.search)}
            value={picked}
            onChange={(next) => {
              setPicked(next.slice(0, 100));
            }}
            queryKey={['category-assign', environmentId]}
            search={productSearch(client)}
          />
        </div>
        <RadioGroup
          aria-label={t(m.products.mode)}
          value={mode}
          onValueChange={(value) => {
            setMode(value === 'additional' ? 'additional' : 'primary');
          }}
        >
          {option('primary', t(m.products.asPrimary), t(m.products.asPrimaryHint))}
          {option('additional', t(m.products.asAdditional), t(m.products.asAdditionalHint))}
        </RadioGroup>
      </div>
    </Dialog>
  );
}
