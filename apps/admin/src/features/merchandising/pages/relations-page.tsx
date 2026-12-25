import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  MANUAL_RELATION_TYPES,
  REJECTION_REASON_CODE_VALUES,
  SYMMETRIC_RELATION_TYPES,
  relationApprove,
  relationBulkCreate,
  relationDelete,
  relationReject,
  relationReorder,
  relationUpdate,
  type ProductRelation,
  type RelationTypeValue,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
  useToast,
} from '../../../shared/ui';
import { productOptionQuery, productRelationsQuery, productSearch } from '../api/queries';
import { BundleOfferWizard } from '../components/bundle-offer-wizard';
import { bundleOfferMessages } from '../lib/bundle-offer-messages';
import { merchandisingMessages } from '../lib/messages';

const m = merchandisingMessages.relations;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const pageRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/relations');

/** §12.1: the display order of the relation type sections. */
const SECTION_ORDER: readonly RelationTypeValue[] = [
  'complementary',
  'frequently_bought_together',
  'accessory',
  'add_on',
  'spare_part',
  'upsell',
  'alternative',
  'replacement',
  'cross_sell',
];
type RejectionReason = (typeof REJECTION_REASON_CODE_VALUES)[number];

function messageOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/**
 * F11 §12.1 "Related products" of one product: the relations by type in display order with
 * pinning, manual order, removal, the suggestions to approve or reject, and the add modal.
 */
export function RelationsPage() {
  const t = useT();
  const router = useRouter();
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'merchandising:write');
  const canDelete = can(dashboard.permissions, 'merchandising:delete');
  const { product: linkedId } = pageRoute.useSearch();
  const linked = useQuery(productOptionQuery(api, environmentId, linkedId));
  // What the person picked wins over the product of the link; null when they cleared it.
  const [picked, setProduct] = useState<PickerOption | null | undefined>(undefined);
  const product = picked === undefined ? (linked.data ?? null) : picked;
  const [adding, setAdding] = useState(false);
  const [offering, setOffering] = useState(false);
  const search = productSearch(api, environmentId);

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite && product !== null ? (
            <>
              <Button
                onClick={() => {
                  setOffering(true);
                }}
              >
                {t(bundleOfferMessages.open)}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setAdding(true);
                }}
              >
                {t(m.add)}
              </Button>
            </>
          ) : undefined
        }
      />
      <div className="flex max-w-5xl flex-col gap-6 p-6">
        <div className="max-w-md">
          <EntityPicker
            label={t(m.product)}
            value={product === null ? [] : [product]}
            queryKey={['merch-relations-product', environmentId]}
            search={search}
            onChange={(next) => {
              setProduct(next.at(-1) ?? null);
            }}
          />
        </div>
        {product === null ? (
          <p className="text-muted-fg text-sm">{t(m.pickProduct)}</p>
        ) : (
          <ProductRelations
            key={product.id}
            environmentId={environmentId}
            productId={product.id}
            base={`/${orgSlug}/${storeSlug}/${envSlug}`}
            canWrite={canWrite}
            canDelete={canDelete}
            onAdd={() => {
              setAdding(true);
            }}
          />
        )}
      </div>
      {adding && product !== null ? (
        <AddDialog
          environmentId={environmentId}
          source={product}
          search={search}
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
      {offering && product !== null ? (
        <BundleOfferWizard
          environmentId={environmentId}
          product={product}
          channels={dashboard.channels}
          timeZone={dashboard.store_settings.timezone}
          canCreate={can(dashboard.permissions, 'discounts:write')}
          onClose={() => {
            setOffering(false);
          }}
        />
      ) : null}
    </>
  );
}

function ProductRelations({
  environmentId,
  productId,
  base,
  canWrite,
  canDelete,
  onAdd,
}: {
  environmentId: string;
  productId: string;
  base: string;
  canWrite: boolean;
  canDelete: boolean;
  onAdd: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const relations = useQuery(productRelationsQuery(api, environmentId, productId));
  const [removing, setRemoving] = useState<ProductRelation | null>(null);
  const [rejecting, setRejecting] = useState<ProductRelation | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
    }
    await queryClient.invalidateQueries();
  };

  if (relations.data === undefined) return null;
  const sections = SECTION_ORDER.map((type) => ({
    type,
    rows:
      (relations.data.by_type as Partial<Record<RelationTypeValue, ProductRelation[]>>)[type] ?? [],
  })).filter((section) => section.rows.length > 0);
  if (sections.length === 0) {
    return (
      <EmptyPanel
        title={t(m.emptyTitle)}
        body={t(m.emptyBody)}
        actions={
          canWrite ? (
            <Button variant="primary" onClick={onAdd}>
              {t(m.addManually)}
            </Button>
          ) : undefined
        }
      />
    );
  }

  const move = (type: RelationTypeValue, active: ProductRelation[], index: number, by: number) => {
    const order = active.map((row) => row.id);
    const [moved] = order.splice(index, 1);
    if (moved === undefined) return;
    order.splice(index + by, 0, moved);
    void run(() =>
      callOperation(client, relationReorder, {
        source_product_id: productId,
        relation_type: type,
        ordered_ids: order,
      }),
    );
  };

  return (
    <div className="flex flex-col gap-6">
      {sections.flatMap((section) => section.rows.filter((row) => row.conflict)).length > 0 ? (
        <div role="alert" className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-sm">
          {sections
            .flatMap((section) => section.rows.filter((row) => row.conflict))
            .map((row) => t(m.conflict, { name: row.target_product.name }))
            .join(' ')}
        </div>
      ) : null}
      {sections.map(({ type, rows }) => {
        const active = rows.filter((row) => row.status === 'active');
        const suggested = rows.filter((row) => row.status === 'suggested');
        return (
          <section key={type} className="flex flex-col gap-2" aria-label={t(m.typeLabel[type])}>
            <h2 className="flex gap-1.5 text-sm font-semibold">
              {t(m.typeLabel[type])}
              <span className="text-muted-fg font-normal">
                {t(m.count, { count: active.length })}
              </span>
            </h2>
            <ul className="flex flex-col">
              {active.map((row, index) => (
                <li
                  key={row.id}
                  className="border-border flex items-center gap-3 border-t py-1.5 text-sm"
                >
                  <a className="hover:underline" href={`${base}/products/${row.target_product.id}`}>
                    {row.target_product.name}
                  </a>
                  {row.target_variant_id === null ? null : (
                    <span className="text-muted-fg text-xs">
                      {t(m.variant, { id: row.target_variant_id })}
                    </span>
                  )}
                  <StatusBadge tone="neutral">{t(m.originLabel[row.origin_detail])}</StatusBadge>
                  <span className="ml-auto flex items-center gap-2">
                    {canWrite ? (
                      <>
                        <Switch
                          aria-label={t(m.pin, { name: row.target_product.name })}
                          checked={row.is_pinned}
                          onCheckedChange={(checked) => {
                            void run(() =>
                              callOperation(client, relationUpdate, {
                                id: row.id,
                                is_pinned: checked,
                              }),
                            );
                          }}
                        />
                        <Button
                          aria-label={t(m.moveUp, { name: row.target_product.name })}
                          disabled={index === 0}
                          onClick={() => {
                            move(type, active, index, -1);
                          }}
                        >
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          aria-label={t(m.moveDown, { name: row.target_product.name })}
                          disabled={index === active.length - 1}
                          onClick={() => {
                            move(type, active, index, 1);
                          }}
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                    {canDelete ? (
                      <Button
                        variant="danger-outline"
                        onClick={() => {
                          setRemoving(row);
                        }}
                      >
                        {t(row.origin === 'manual' ? m.remove : m.removeAutomated)}
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            {suggested.length === 0 ? null : (
              <div className="bg-warn-bg flex flex-col gap-1 rounded-md p-2">
                <div className="flex items-center justify-between text-xs font-semibold">
                  {t(m.suggested)}
                  {canWrite && suggested.length > 1 ? (
                    <Button
                      onClick={() => {
                        void run(() =>
                          callOperation(client, relationApprove, {
                            ids: suggested.map((row) => row.id),
                          }),
                        );
                      }}
                    >
                      {t(m.approveAll)}
                    </Button>
                  ) : null}
                </div>
                {suggested.map((row) => (
                  <div key={row.id} className="flex items-center gap-3 text-sm">
                    <span>{row.target_product.name}</span>
                    <StatusBadge tone="warn">{t(m.originLabel[row.origin_detail])}</StatusBadge>
                    {canWrite ? (
                      <span className="ml-auto flex gap-2">
                        <Button
                          onClick={() => {
                            void run(() =>
                              callOperation(client, relationApprove, { ids: [row.id] }),
                            );
                          }}
                        >
                          {t(m.approve)}
                        </Button>
                        <Button
                          onClick={() => {
                            setRejecting(row);
                          }}
                        >
                          {t(m.reject)}
                        </Button>
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })}
      {removing === null ? null : (
        <ConfirmDialog
          open
          destructive
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          title={t(m.removeTitle, { name: removing.target_product.name })}
          body={t(m.removeBody)}
          confirmLabel={t(m.remove)}
          onConfirm={() => {
            const row = removing;
            setRemoving(null);
            void run(() => callOperation(client, relationDelete, { id: row.id }));
          }}
        />
      )}
      {rejecting === null ? null : (
        <RejectDialog
          relation={rejecting}
          onClose={() => {
            setRejecting(null);
          }}
          onReject={(reason) => {
            const row = rejecting;
            setRejecting(null);
            void run(() =>
              callOperation(client, relationReject, {
                ids: [row.id],
                rejection_reason_code: reason,
              }),
            );
          }}
        />
      )}
    </div>
  );
}

function RejectDialog({
  relation,
  onClose,
  onReject,
}: {
  relation: ProductRelation;
  onClose: () => void;
  onReject: (reason: RejectionReason) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<RejectionReason>('not_complementary');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.rejectTitle, { name: relation.target_product.name })}
      footer={
        <Button
          variant="danger"
          onClick={() => {
            onReject(reason);
          }}
        >
          {t(m.reject)}
        </Button>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(m.rejectReason)}
        <Select
          value={reason}
          onValueChange={(value) => {
            setReason(value as RejectionReason);
          }}
          options={REJECTION_REASON_CODE_VALUES.map((code) => ({
            value: code,
            label: t(m.rejectionLabel[code]),
          }))}
        />
      </label>
    </Dialog>
  );
}

function AddDialog({
  environmentId,
  source,
  search,
  onClose,
}: {
  environmentId: string;
  source: PickerOption;
  search: (query: string, signal: AbortSignal) => Promise<PickerOption[]>;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const { api } = router.options.context;
  const [targets, setTargets] = useState<PickerOption[]>([]);
  const [type, setType] = useState<RelationTypeValue>('complementary');
  const [reverse, setReverse] = useState(true);
  const [problems, setProblems] = useState<string[]>([]);
  const symmetric = (SYMMETRIC_RELATION_TYPES as readonly string[]).includes(type);

  const add = async () => {
    if (targets.some((target) => target.id === source.id)) {
      setProblems([t(m.self)]);
      return;
    }
    try {
      const result = await callOperation({ ...api, environmentId }, relationBulkCreate, {
        items: targets.map((target) => ({
          source_product_id: source.id,
          target_product_id: target.id,
          relation_type: type,
          ...(symmetric ? { create_inverse: reverse } : {}),
        })),
      });
      await queryClient.invalidateQueries();
      const failed = result.results.filter((entry) => entry.error !== null);
      const added = result.results.length - failed.length;
      if (added > 0) show({ message: t(m.added, { count: added }) });
      if (failed.length === 0) {
        onClose();
        return;
      }
      setProblems(
        failed.map((entry) =>
          t(m.itemFailed, {
            name: targets[entry.index]?.label ?? '',
            message: entry.error?.message ?? '',
          }),
        ),
      );
      setTargets(targets.filter((_, index) => failed.some((entry) => entry.index === index)));
    } catch (error) {
      setProblems([messageOf(error) ?? t(m.failed)]);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.addTitle)}
      footer={
        <Button
          variant="primary"
          disabled={targets.length === 0}
          onClick={() => {
            void add();
          }}
        >
          {t(m.add)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <EntityPicker
          label={t(m.targets)}
          multiple
          value={targets}
          queryKey={['merch-relations-target', environmentId]}
          search={search}
          onChange={setTargets}
        />
        <label className="flex flex-col gap-1 text-sm">
          {t(m.type)}
          <Select
            value={type}
            onValueChange={(value) => {
              setType(value as RelationTypeValue);
            }}
            options={MANUAL_RELATION_TYPES.map((value) => ({
              value,
              label: t(m.typeLabel[value]),
            }))}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={symmetric ? reverse : false}
            disabled={!symmetric}
            onCheckedChange={setReverse}
          />
          {t(m.reverse)}
        </label>
        {symmetric ? null : <p className="text-muted-fg text-xs">{t(m.reverseDirectional)}</p>}
        {problems.length === 0 ? null : (
          <ul role="alert" className="text-bad-fg text-sm">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
