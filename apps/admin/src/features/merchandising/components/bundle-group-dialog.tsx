import { callOperation } from '@commerce/api-client';
import {
  bundleChoiceGroupCreate,
  bundleChoiceGroupDelete,
  bundleChoiceGroupUpdate,
  MAX_BUNDLE_SELECTOR_OPTIONS,
  type BundleChoiceGroup,
} from '@commerce/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { Button, Checkbox, Dialog, Input, Select, Textarea } from '../../../shared/ui';
import { dashboardContextQuery } from '../../dashboard';
import { PredicateBuilder, simplify } from '../../discounts';
import { useBundleSave, type BundleChannel, type Client } from '../api/bundle-queries';
import { variantSearch } from '../api/placement-queries';
import { productSearch, productNameQuery } from '../api/queries';
import { filledAmounts, isAmount } from '../lib/bundle-form';
import { bundleMessages as m } from '../lib/bundle-messages';
import { TranslationRows } from './translation-rows';

const LIMITS = Array.from({ length: 20 }, (_, index) => String(index + 1));

/** A choice group: its options, how many the shopper picks and extra charges (§12.2 Choice groups). */
export function BundleGroupDialog({
  client,
  productId,
  group,
  inUse,
  channels,
  nameOf,
  onSaved,
  onClose,
}: {
  client: Client;
  productId: string;
  /** Null creates a group. */
  group: BundleChoiceGroup | null;
  inUse: boolean;
  channels: readonly BundleChannel[];
  nameOf: (variantId: string) => string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [source, setSource] = useState(group?.option_source ?? 'variants');
  const [options, setOptions] = useState<PickerOption[]>(() =>
    (group?.option_variant_ids ?? []).map((id) => ({ id, label: nameOf(id) })),
  );
  const [selector, setSelector] = useState<unknown>(group?.option_selector ?? null);
  const [translations, setTranslations] = useState(() =>
    (group?.translations ?? []).map((entry) => ({
      locale: entry.locale,
      name: entry.name ?? '',
      description: entry.description ?? '',
    })),
  );
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(client, client.environmentId));
  const [picked, setPicked] = useState<PickerOption | null>(null);
  const savedProduct = useQuery(productNameQuery(client, group?.option_product_id ?? null));
  const product =
    picked ??
    (group?.option_product_id
      ? {
          id: group.option_product_id,
          label: savedProduct.data?.name ?? group.option_product_id,
        }
      : null);
  const [min, setMin] = useState(String(group?.min_choices ?? 1));
  const [max, setMax] = useState(String(group?.max_choices ?? 1));
  const [duplicates, setDuplicates] = useState(group?.allow_duplicates ?? true);
  const [surcharges, setSurcharges] = useState(group?.option_surcharges ?? {});
  const [confirming, setConfirming] = useState(false);
  const { run, problem, setProblem, busy } = useBundleSave(() => {
    onSaved();
    onClose();
  });

  const translatable = dashboard.content_locales.filter(
    (locale) => locale !== dashboard.default_locale,
  );

  const save = () => {
    const listed = source === 'variants';
    const conditions = source === 'selector' ? simplify(selector) : null;
    const empty = {
      variants: options.length === 0,
      product_variants: product === null,
      selector: conditions === null,
    };
    if (empty[source]) {
      setProblem(t(m.groups.optionsRequired));
      return;
    }
    if (Number(max) < Number(min)) {
      setProblem(t(m.groups.limitsInvalid));
      return;
    }
    const kept = listed
      ? Object.fromEntries(
          options.flatMap((option) =>
            surcharges[option.id] ? [[option.id, surcharges[option.id] ?? {}]] : [],
          ),
        )
      : surcharges;
    const amounts = Object.values(kept).flatMap((byChannel) => Object.values(byChannel));
    if (amounts.some((value) => value.trim() !== '' && !isAmount(value))) {
      setProblem(t(m.groups.surchargeInvalid));
      return;
    }
    const body = {
      name: name.trim(),
      description: description.trim() === '' ? null : description.trim(),
      option_source: source,
      option_variant_ids: listed ? options.map((option) => option.id) : [],
      option_product_id: source === 'product_variants' ? (product?.id ?? null) : null,
      option_selector: conditions as Record<string, unknown> | null,
      min_choices: Number(min),
      max_choices: Number(max),
      allow_duplicates: duplicates,
      option_surcharges: Object.fromEntries(
        Object.entries(kept)
          .map(([option, byChannel]) => [option, filledAmounts(byChannel)] as const)
          .filter(([, byChannel]) => Object.keys(byChannel).length > 0),
      ),
      translations: translations.map((entry) => ({
        locale: entry.locale,
        name: entry.name.trim() || null,
        description: entry.description.trim() || null,
      })),
    };
    void run(() =>
      group
        ? callOperation(client, bundleChoiceGroupUpdate, {
            id: group.id,
            ...body,
            expected_version: group.version,
          })
        : callOperation(client, bundleChoiceGroupCreate, { bundle_product_id: productId, ...body }),
    );
  };

  const limit = (label: string, value: string, onChange: (value: string) => void) => (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <Select
        aria-label={label}
        value={value}
        onValueChange={onChange}
        options={LIMITS.map((item) => ({ value: item, label: item }))}
      />
    </div>
  );

  if (group && confirming) {
    return (
      <Dialog
        open
        title={t(m.groups.removeTitle, { name: group.name })}
        onOpenChange={(open) => {
          if (!open) setConfirming(false);
        }}
        footer={
          <>
            <Button
              onClick={() => {
                setConfirming(false);
              }}
            >
              {t(m.cancel)}
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                void run(() => callOperation(client, bundleChoiceGroupDelete, { id: group.id }));
              }}
            >
              {t(m.groups.remove)}
            </Button>
          </>
        }
      >
        <p className="text-sm">{t(m.groups.removeBody)}</p>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      variant="large"
      title={t(group ? m.groups.editTitle : m.groups.newTitle)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footerStart={
        group ? (
          <Button
            variant="danger"
            onClick={() => {
              if (inUse) setProblem(t(m.groups.inUse));
              else setConfirming(true);
            }}
          >
            {t(m.groups.remove)}
          </Button>
        ) : undefined
      }
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button variant="primary" disabled={busy || name.trim() === ''} onClick={save}>
            {t(m.save)}
          </Button>
        </>
      }
    >
      <div className="flex min-h-72 flex-col gap-3 px-1 pb-1">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.groups.name)}
          <Input
            maxLength={120}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.groups.description)}
          <Textarea
            rows={2}
            maxLength={500}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.groups.source)}</span>
            <Select
              aria-label={t(m.groups.source)}
              value={source}
              onValueChange={(next) => {
                setSource(next as BundleChoiceGroup['option_source']);
              }}
              options={[
                { value: 'variants', label: t(m.groups.sourceVariants) },
                { value: 'product_variants', label: t(m.groups.sourceProduct) },
                { value: 'selector', label: t(m.groups.sourceSelector) },
              ]}
            />
          </div>
          {limit(t(m.groups.min), min, setMin)}
          {limit(t(m.groups.max), max, setMax)}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={duplicates} onCheckedChange={setDuplicates} />
          {t(m.groups.duplicates)}
        </label>
        {source === 'variants' ? (
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.groups.options)}</span>
            <EntityPicker
              multiple
              label={t(m.groups.options)}
              value={options}
              queryKey={['variant.list', client.environmentId, 'bundle-picker']}
              search={variantSearch(client, client.environmentId)}
              onChange={setOptions}
            />
          </div>
        ) : null}
        {source === 'product_variants' ? (
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.groups.product)}</span>
            <EntityPicker
              label={t(m.groups.product)}
              value={product ? [product] : []}
              queryKey={['product.list', client.environmentId, 'bundle-picker']}
              search={productSearch(client, client.environmentId)}
              onChange={([option]) => {
                setPicked(option ?? null);
              }}
            />
          </div>
        ) : null}
        {source === 'selector' ? (
          <div className="flex flex-col gap-1">
            <PredicateBuilder
              kind="catalogue"
              value={selector}
              onChange={setSelector}
              label={t(m.groups.selector)}
              emptyLabel={t(m.groups.selectorEmpty)}
              client={client}
              channels={dashboard.channels}
            />
            <p className="text-muted-fg text-xs">
              {t(m.groups.selectorHelp, { max: MAX_BUNDLE_SELECTOR_OPTIONS })}
            </p>
          </div>
        ) : null}
        {source === 'variants' && options.length > 0 && channels.length > 0 ? (
          <div className="flex flex-col gap-1">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-fg text-left text-xs">
                  <th className="py-1 font-normal">{t(m.groups.surcharges)}</th>
                  {channels.map((channel) => (
                    <th key={channel.id} className="px-2 font-normal">
                      {t(m.channelCurrency, { channel: channel.name, currency: channel.currency })}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {options.map((option) => (
                  <tr key={option.id} className="border-border border-t">
                    <td className="py-1.5 pr-2">{option.label}</td>
                    {channels.map((channel) => (
                      <td key={channel.id} className="px-2 py-1.5">
                        <Input
                          aria-label={t(m.groups.surchargeOf, {
                            name: option.label,
                            channel: channel.name,
                          })}
                          inputMode="decimal"
                          value={surcharges[option.id]?.[channel.id] ?? ''}
                          onChange={(event) => {
                            setSurcharges((previous) => ({
                              ...previous,
                              [option.id]: {
                                ...previous[option.id],
                                [channel.id]: event.target.value,
                              },
                            }));
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-muted-fg text-xs">{t(m.groups.surchargeHelp)}</p>
          </div>
        ) : null}
        {translatable.length > 0 || translations.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t(m.groups.translations)}</legend>
            <TranslationRows
              value={translations}
              onChange={setTranslations}
              fields={[
                { name: 'name', label: t(m.groups.name), max: 120 },
                { name: 'description', label: t(m.groups.description), max: 500 },
              ]}
              locales={translatable}
              outdated={
                new Set(
                  (group?.translations ?? []).flatMap((entry) =>
                    entry.is_outdated ? [entry.locale] : [],
                  ),
                )
              }
              empty={m.groups.noTranslations}
            />
          </fieldset>
        ) : null}
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
