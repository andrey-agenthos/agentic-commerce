import type { ApiClientOptions } from '@commerce/api-client';
import type { AttributeUsage } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link, getRouteApi } from '@tanstack/react-router';
import { Card } from '../../../shared/form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, StatusBadge } from '../../../shared/ui';
import { attributeUsageQuery } from '../api/queries';
import { attributesMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const SHOWN = 5;

type TypeUsage = AttributeUsage['product_types'][number];
type Props = { client: ApiClientOptions; environmentId: string; attribute: string };

function TypeLink({ type }: { type: TypeUsage }) {
  const params = storeRoute.useParams();
  return (
    <Link
      to="/$orgSlug/$storeSlug/$envSlug/product-types/$productTypeId"
      params={{ ...params, productTypeId: type.id }}
      className="min-w-0 truncate underline-offset-2 hover:underline"
    >
      {type.name}
    </Link>
  );
}

function LevelBadge({ type }: { type: TypeUsage }) {
  const t = useT();
  return (
    <StatusBadge tone="neutral">
      {t(
        type.is_variant_selection
          ? m.usage.levelOption
          : type.level === 'variant'
            ? m.usage.levelVariant
            : m.usage.levelProduct,
      )}
    </StatusBadge>
  );
}

function UsageState({ failed }: { failed: boolean }) {
  const t = useT();
  return failed ? (
    <p role="alert" className="text-bad-fg text-sm">
      {t(m.usage.failed)}
    </p>
  ) : (
    <p role="status" className="text-muted-fg text-sm">
      {t(m.detail.loading)}
    </p>
  );
}

/** Where the attribute is used, next to the form (F06 §12.3): the first types and the counts. */
export function UsageCard({ onMore, ...props }: Props & { onMore: () => void }) {
  const t = useT();
  const { data, isError } = useQuery(
    attributeUsageQuery(props.client, props.environmentId, props.attribute),
  );
  if (!data) {
    return (
      <Card title={t(m.detail.usageCard)}>
        <UsageState failed={isError} />
      </Card>
    );
  }
  const more = data.product_types.length - SHOWN;
  return (
    <Card title={t(m.detail.usageCard)}>
      {data.product_types.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.usage.none)}</p>
      ) : (
        <>
          <p className="text-sm font-medium">
            {t(m.usage.typeCount, { count: data.product_types.length })}
          </p>
          <ul className="flex flex-col gap-2 text-sm">
            {data.product_types.slice(0, SHOWN).map((type) => (
              <li
                key={`${type.id}:${type.level}`}
                className="flex items-center justify-between gap-2"
              >
                <TypeLink type={type} />
                <LevelBadge type={type} />
              </li>
            ))}
          </ul>
          {more > 0 ? (
            <Button size="sm" variant="ghost" className="self-start" onClick={onMore}>
              {t(m.usage.more, { count: more })}
            </Button>
          ) : null}
        </>
      )}
      <p className="text-muted-fg text-xs">
        {t(m.usage.owners, { products: data.products, variants: data.variants })}
      </p>
    </Card>
  );
}

/** The Usage tab (§12.3.4): the counts and every product type that assigns the attribute. */
export function UsageTab(props: Props) {
  const t = useT();
  const format = useFormat();
  const { data, isError } = useQuery(
    attributeUsageQuery(props.client, props.environmentId, props.attribute),
  );
  if (!data) return <UsageState failed={isError} />;
  const tiles = [
    { label: m.usage.types, value: data.product_types.length },
    { label: m.usage.products, value: data.products },
    { label: m.usage.variants, value: data.variants },
    { label: m.usage.published, value: data.published_products },
  ];
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((tile) => (
          <div
            key={tile.label.key}
            className="bg-panel border-border flex flex-col gap-1 rounded-lg border p-4"
          >
            <dt className="text-muted-fg text-xs">{t(tile.label)}</dt>
            <dd className="num text-lg font-semibold">{format.number(tile.value)}</dd>
          </div>
        ))}
      </dl>
      <Card title={t(m.usage.types)}>
        {data.product_types.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.usage.none)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-muted-fg text-left text-xs">
              <tr>
                <th className="py-2 font-medium">{t(m.columns.name)}</th>
                <th className="py-2 font-medium">{t(m.usage.level)}</th>
                <th className="py-2 font-medium">{t(m.usage.required)}</th>
                <th className="py-2 text-right font-medium">{t(m.usage.products)}</th>
              </tr>
            </thead>
            <tbody>
              {data.product_types.map((type) => (
                <tr key={`${type.id}:${type.level}`} className="border-border border-t">
                  <td className="py-2">
                    <TypeLink type={type} />
                  </td>
                  <td className="py-2">
                    <LevelBadge type={type} />
                  </td>
                  <td className="py-2">{type.required ? t(m.usage.yes) : ''}</td>
                  <td className="num py-2 text-right">{format.number(type.product_count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
