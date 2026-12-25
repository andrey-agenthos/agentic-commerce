import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeList,
  brandList,
  categoryList,
  collectionList,
  pageList,
  productList,
  segmentList,
  tagList,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { allOf } from '../../../shared/list';
import { useCreateEntity } from './create-entity';

export type PickerEntity =
  | 'product'
  | 'category'
  | 'collection'
  | 'brand'
  | 'tag'
  | 'page'
  | 'segment'
  | 'attribute'
  | 'filterable_attribute';

type Lookup = { search?: string; ids?: readonly string[] };

/** Options of an entity from its `*.list` operation, by search text or by ids. */
export async function entityOptions(
  api: ApiClientOptions,
  entity: PickerEntity,
  { search, ids }: Lookup,
  signal?: AbortSignal,
): Promise<PickerOption[]> {
  const filter: Record<string, unknown> = ids ? { id: { in: [...ids] } } : {};
  const base = {
    first: ids ? Math.min(Math.max(ids.length, 1), 100) : 20,
    ...(search ? { search } : {}),
  };
  const withFilter = (extra: Record<string, unknown> = {}) => {
    const where = { ...filter, ...extra };
    return Object.keys(where).length > 0 ? { ...base, filter: allOf(where) } : base;
  };
  const named = async (page: Promise<{ items: { id: string; name: string }[] }>) =>
    (await page).items.map((item) => ({ id: item.id, label: item.name }));
  const options = signal ? { signal } : {};
  switch (entity) {
    case 'product':
      return named(callOperation(api, productList, withFilter(), options));
    case 'category':
      return named(callOperation(api, categoryList, withFilter(), options));
    case 'collection':
      return named(callOperation(api, collectionList, withFilter(), options));
    case 'brand':
      return named(callOperation(api, brandList, withFilter(), options));
    case 'tag':
      return named(callOperation(api, tagList, withFilter(), options));
    case 'segment':
      return named(callOperation(api, segmentList, withFilter(), options));
    case 'attribute':
      return named(callOperation(api, attributeList, withFilter(), options));
    case 'filterable_attribute':
      return named(
        callOperation(
          api,
          attributeList,
          withFilter(ids ? {} : { filterable_in_storefront: { eq: true } }),
          options,
        ),
      );
    case 'page': {
      const page = await callOperation(api, pageList, withFilter(), options);
      return page.items.map((item) => ({ id: item.id, label: item.title, secondary: item.slug }));
    }
  }
}

type IdPickerProps = {
  api: ApiClientOptions & { environmentId: string };
  entity: PickerEntity;
  label: string;
  /** Selected ids. */
  value: readonly string[];
  onChange: (value: string[]) => void;
  multiple?: boolean;
  disabled?: boolean;
  /** Offers "Create {entity}" in a dialog where the entity and the user's permissions allow. */
  creatable?: boolean;
};

/**
 * An entity picker over ids: the form keeps ids, the picker shows names (looked up once by id,
 * then remembered from what the user picked). An id that cannot be looked up shows itself.
 */
export function IdPicker({
  api,
  entity,
  label,
  value,
  onChange,
  multiple = false,
  disabled = false,
  creatable = false,
}: IdPickerProps) {
  const [known, setKnown] = useState<Record<string, string>>({});
  const remember = (options: readonly PickerOption[]) => {
    setKnown((current) => ({
      ...current,
      ...Object.fromEntries(options.map((option) => [option.id, option.label])),
    }));
  };
  // F25 §12.8.2: the new entity is selected at once; the form underneath keeps its input.
  const { onCreate, dialog } = useCreateEntity(creatable && !disabled ? entity : '', (option) => {
    remember([option]);
    onChange(multiple ? [...value.filter((id) => id !== option.id), option.id] : [option.id]);
  });
  const missing = value.filter((id) => !(id in known));
  const resolved = useQuery({
    queryKey: ['search-settings-labels', entity, api, missing],
    queryFn: ({ signal }) => entityOptions(api, entity, { ids: missing }, signal),
    enabled: missing.length > 0,
    retry: false,
  });
  const labels: Record<string, string> = {
    ...Object.fromEntries((resolved.data ?? []).map((option) => [option.id, option.label])),
    ...known,
  };
  return (
    <>
      <EntityPicker
        label={label}
        multiple={multiple}
        disabled={disabled}
        value={value.map((id) => ({ id, label: labels[id] ?? id }))}
        queryKey={['search-settings-picker', entity, api.environmentId]}
        search={(search, signal) => entityOptions(api, entity, { search }, signal)}
        {...(onCreate === undefined ? {} : { onCreate })}
        onChange={(next) => {
          remember(next);
          onChange(next.map((option) => option.id));
        }}
      />
      {dialog}
    </>
  );
}
