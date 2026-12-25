import type { BundleChoiceGroup, Product } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, ErrorPanel, StatusBadge, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import {
  bundleItemsQuery,
  bundleQuery,
  type BundleChannel,
  type Client,
} from '../api/bundle-queries';
import { groupInUse, itemIds } from '../lib/bundle-form';
import { bundleMessages as m } from '../lib/bundle-messages';
import { BundleComponentsDialog } from './bundle-components-dialog';
import { BundleGroupDialog } from './bundle-group-dialog';
import { BundleSettingsDialog } from './bundle-settings-dialog';
import { BundleSummary } from './bundle-summary';

type Editing =
  | { what: 'settings' }
  | { what: 'components' }
  | { what: 'group'; group: BundleChoiceGroup | null };

/**
 * What a product of kind `bundle` consists of (F11 §12.2): settings, items per variant, choice
 * groups, and price and stock per channel. Everything is edited in a dialog over the product
 * editor and saved on its own, so unsaved product fields stay as they are (BR-F25-56).
 */
export function BundleCard({
  client,
  product,
  channels: all,
  canWrite,
  canReadCost,
  canReadStock,
  onChanged,
}: {
  client: Client;
  product: Product;
  /** The channels of the store; the card shows the ones the product is listed in. */
  channels: readonly BundleChannel[];
  canWrite: boolean;
  canReadCost: boolean;
  canReadStock: boolean;
  onChanged: () => void;
}) {
  const t = useT();
  const { data: bundle, isError, error, refetch } = useQuery(bundleQuery(client, product.id));
  const items = useQuery({
    ...bundleItemsQuery(client, bundle ? itemIds(bundle) : []),
    placeholderData: (previous) => previous,
  });
  const [chosen, setChosen] = useState('');
  const [editing, setEditing] = useState<Editing | null>(null);
  const close = () => {
    setEditing(null);
  };

  if (!bundle) {
    return (
      <Card title={t(m.title)}>
        {isError ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : null}
      </Card>
    );
  }
  const found = items.data ?? new Map<string, never>();
  const nameOf = (id: string) => found.get(id)?.display_name ?? id;
  const skuOf = (id: string) => found.get(id)?.sku ?? null;
  const { definition, choice_groups: groups } = bundle;
  const channels = all.filter((channel) =>
    product.channel_listings.some((listing) => listing.channel === channel.id),
  );
  const variants = product.variants.flatMap((variant) => {
    const own = bundle.variants.find((entry) => entry.variant_id === variant.id);
    return own ? [{ ...own, name: variant.display_name }] : [];
  });
  const variant = variants.find((entry) => entry.variant_id === chosen) ?? variants[0];

  return (
    <Card
      title={t(m.title)}
      actions={
        canWrite ? (
          <Button
            size="sm"
            onClick={() => {
              setEditing({ what: 'settings' });
            }}
          >
            {t(m.settings.edit)}
          </Button>
        ) : null
      }
    >
      <div className="flex flex-wrap gap-2">
        <StatusBadge tone="neutral">{t(m.kind[definition.bundle_kind])}</StatusBadge>
        <StatusBadge tone="neutral">{t(m.strategy[definition.price_strategy])}</StatusBadge>
        <StatusBadge tone="neutral">{t(m.returns[definition.return_policy])}</StatusBadge>
        <StatusBadge tone="neutral">
          {t(definition.ship_together ? m.flags.shipTogether : m.flags.separate)}
        </StatusBadge>
      </div>
      {variants.length > 1 && variant ? (
        <Tabs value={variant.variant_id} onValueChange={setChosen}>
          <TabsList>
            {variants.map((entry) => (
              <TabsTrigger key={entry.variant_id} value={entry.variant_id}>
                {entry.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : null}
      {variant ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{t(m.components.title)}</h3>
            {canWrite ? (
              <Button
                size="sm"
                onClick={() => {
                  setEditing({ what: 'components' });
                }}
              >
                {t(m.components.edit)}
              </Button>
            ) : null}
          </div>
          {variant.components.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.components.empty)}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {variant.components.map((item) => (
                <li key={item.id}>
                  {t(m.components.line, {
                    quantity: item.quantity,
                    name:
                      item.component_variant_id === null
                        ? t(m.components.group, {
                            name:
                              groups.find((group) => group.id === item.choice_group_id)?.name ?? '',
                          })
                        : nameOf(item.component_variant_id),
                  })}
                  {item.component_variant_id === null ? null : (
                    <span className="text-muted-fg ml-2 font-mono text-xs">
                      {skuOf(item.component_variant_id)}
                    </span>
                  )}
                  {item.is_optional ? (
                    <span className="text-muted-fg ml-1">{t(m.components.optionalLine)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">{t(m.groups.title)}</h3>
          {canWrite ? (
            <Button
              size="sm"
              onClick={() => {
                setEditing({ what: 'group', group: null });
              }}
            >
              {t(m.groups.add)}
            </Button>
          ) : null}
        </div>
        {groups.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.groups.help)}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {groups.map((group) => (
              <li key={group.id} className="flex items-center gap-2">
                <span className="flex-1">
                  {group.name}
                  <span className="text-muted-fg block text-xs">
                    {t(m.groups.summary, {
                      choose:
                        group.min_choices === group.max_choices
                          ? t(m.groups.choose, { count: group.min_choices })
                          : t(m.groups.chooseRange, {
                              min: group.min_choices,
                              max: group.max_choices,
                            }),
                      options:
                        group.option_source === 'variants'
                          ? t(m.groups.optionCount, { count: group.option_variant_ids.length })
                          : t(
                              group.option_source === 'selector'
                                ? m.groups.sourceSelector
                                : m.groups.sourceProduct,
                            ),
                    })}
                  </span>
                  {groupInUse(bundle, group) ? null : (
                    <span className="text-warn-fg block text-xs">{t(m.groups.unused)}</span>
                  )}
                </span>
                {canWrite ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t(m.groups.editOf, { name: group.name })}
                    onClick={() => {
                      setEditing({ what: 'group', group });
                    }}
                  >
                    {t(m.edit)}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {variant && variant.components.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t(m.summary.title)}</h3>
          {channels.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.summary.notListed)}</p>
          ) : (
            <BundleSummary
              client={client}
              bundle={bundle}
              variant={variant}
              channels={channels}
              items={found}
              nameOf={nameOf}
              canReadCost={canReadCost}
              canReadStock={canReadStock}
            />
          )}
          {definition.price_managed ? (
            <p className="text-muted-fg text-xs">{t(m.summary.managed)}</p>
          ) : null}
        </section>
      ) : null}
      {editing?.what === 'settings' ? (
        <BundleSettingsDialog
          client={client}
          productId={product.id}
          definition={definition}
          channels={channels}
          onSaved={onChanged}
          onClose={close}
        />
      ) : null}
      {editing?.what === 'components' && variant ? (
        <BundleComponentsDialog
          client={client}
          bundleVariant={{ id: variant.variant_id, name: variant.name }}
          components={variant.components}
          definition={definition}
          groups={groups}
          channels={channels}
          nameOf={nameOf}
          skuOf={skuOf}
          onSaved={onChanged}
          onClose={close}
        />
      ) : null}
      {editing?.what === 'group' ? (
        <BundleGroupDialog
          client={client}
          productId={product.id}
          group={editing.group}
          inUse={editing.group !== null && groupInUse(bundle, editing.group)}
          channels={channels}
          nameOf={nameOf}
          onSaved={onChanged}
          onClose={close}
        />
      ) : null}
    </Card>
  );
}
