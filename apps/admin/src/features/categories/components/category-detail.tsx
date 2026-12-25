import type { Category } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { DetailList, formMessages } from '../../../shared/form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, StatusBadge, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { categoryQuery } from '../api/queries';
import { useCategoryAccess } from '../hooks/use-categories';
import { categoryMessages as m } from '../lib/messages';
import type { CategoryTab } from '../lib/search';
import { CategoryProducts } from './category-products';
import { CategorySeo } from './category-seo';
import type { NodeAction } from './category-tree';

type CategoryDetailProps = {
  id: string;
  tab: CategoryTab;
  onTab: (tab: CategoryTab) => void;
  onSelect: (id: string | undefined) => void;
  onAction: (action: NodeAction, id: string) => void;
  nameOf: (id: string) => string;
  /** §12.2.4, the filters of the category page; they belong to the search settings. */
  filters: (id: string) => ReactNode;
};

/** The right pane: one category (F08 §12.2). */
export function CategoryDetail({
  id,
  tab,
  onTab,
  onSelect,
  onAction,
  nameOf,
  filters,
}: CategoryDetailProps) {
  const t = useT();
  const { client, environmentId, canWrite, canDelete } = useCategoryAccess();
  const { data: category, isError } = useQuery(categoryQuery(client, environmentId, id));
  const back = (
    <Button
      variant="ghost"
      size="sm"
      className="self-start md:hidden"
      onClick={() => {
        onSelect(undefined);
      }}
    >
      <ArrowLeft aria-hidden="true" className="size-4" />
      {t(m.tree.back)}
    </Button>
  );
  if (!category) {
    return (
      <>
        {back}
        <p role={isError ? 'alert' : 'status'} className="text-muted-fg text-sm">
          {t(isError ? m.detail.loadFailed : m.detail.loading)}
        </p>
      </>
    );
  }
  return (
    <>
      {back}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          {category.ancestors.length > 0 ? (
            <p className="text-muted-fg flex flex-wrap items-center gap-1 text-xs">
              {category.ancestors.map((ancestor) => (
                <Button
                  key={ancestor.id}
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1"
                  onClick={() => {
                    onSelect(ancestor.id);
                  }}
                >
                  {ancestor.name}
                </Button>
              ))}
            </p>
          ) : null}
          <h2 className="truncate text-base font-semibold">{category.name}</h2>
        </div>
        {category.effective_visibility ? null : (
          <StatusBadge tone="neutral">{t(m.tree.hidden)}</StatusBadge>
        )}
        {canWrite ? (
          <>
            <Button
              onClick={() => {
                onAction('move', id);
              }}
            >
              {t(m.actions.move)}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                onAction('edit', id);
              }}
            >
              {t(formMessages.edit)}
            </Button>
          </>
        ) : null}
        {canDelete ? (
          <Button
            variant="danger-outline"
            onClick={() => {
              onAction('delete', id);
            }}
          >
            {t(m.detail.delete)}
          </Button>
        ) : null}
      </div>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          onTab(value as CategoryTab);
        }}
      >
        <TabsList aria-label={t(m.tabs.label)}>
          <TabsTrigger value="general">{t(m.tabs.general)}</TabsTrigger>
          <TabsTrigger value="products">{t(m.tabs.products)}</TabsTrigger>
          <TabsTrigger value="filters">{t(m.tabs.filters)}</TabsTrigger>
          <TabsTrigger value="seo">{t(m.tabs.seo)}</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'products' ? (
        <CategoryProducts key={id} category={category} nameOf={nameOf} />
      ) : tab === 'filters' ? (
        filters(id)
      ) : tab === 'seo' ? (
        <CategorySeo key={`${id}-${String(category.version)}`} category={category} />
      ) : (
        <General category={category} />
      )}
    </>
  );
}

function General({ category }: { category: Category }) {
  const t = useT();
  const format = useFormat();
  const sort = t(m.form.sorts[category.effective_default_sort]);
  return (
    <DetailList
      rows={[
        { label: t(m.detail.path), value: <span className="num">{category.slug_path}</span> },
        { label: t(m.detail.parent), value: category.parent?.name ?? t(m.move.root) },
        {
          label: t(m.form.visible),
          value:
            category.is_visible && !category.effective_visibility
              ? t(m.detail.hiddenAbove)
              : t(category.is_visible ? formMessages.yes : formMessages.no),
        },
        {
          label: t(m.detail.products),
          value: (
            <span className="num">
              {t(m.detail.productCounts, {
                direct: format.number(category.product_count_direct),
                total: format.number(category.product_count_total),
              })}
            </span>
          ),
        },
        {
          label: t(m.detail.children),
          value: <span className="num">{format.number(category.children_count)}</span>,
        },
        {
          label: t(m.detail.sort),
          value:
            category.default_sort === null && category.parent !== null
              ? t(m.detail.sortInherited, { sort })
              : sort,
        },
        { label: t(m.detail.updated), value: format.date(category.updated_at) },
      ]}
    />
  );
}
