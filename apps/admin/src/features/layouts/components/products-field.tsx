import { callOperation } from '@commerce/api-client';
import { variantList } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useId } from 'react';
import { targetSearch } from '../../content';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Button, Input, Select } from '../../../shared/ui';
import type { FieldSpec } from '../lib/draft';
import { entityNameKey, useEntityNames } from '../lib/entities';
import { humanize } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';
import { EntityField } from './entity-field';
import { FieldFrame } from './field-frame';
import {
  listOption,
  numberOption,
  problemOf,
  recordOf,
  textValue,
  type FieldEnv,
  type FieldProblems,
} from './field-support';

type Props = {
  path: string;
  label: string;
  help: string | undefined;
  spec: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  problems: FieldProblems;
  env: FieldEnv;
};

/** §8.2 `product`: one product and, where the field allows it, one of its variants. */
export function ProductField(props: Props) {
  const { path, label, help, spec, value, onChange, disabled, problems, env } = props;
  const t = useT();
  const current = recordOf(value);
  const productId = textValue(current['product_id']);
  const variantId = textValue(current['variant_id']);
  const problem = problemOf(problems, path);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: the environment id in the key identifies the client
  const variants = useQuery({
    queryKey: ['layout-variants', env.client.environmentId, productId],
    queryFn: () => callOperation(env.client, variantList, { product: productId, first: 100 }),
    enabled: spec['allow_variant'] === true && productId !== '',
  });
  return (
    <FieldFrame label={label} required={spec['required'] === true} help={help} problem={problem}>
      <EntityField
        type="product"
        label={label}
        client={env.client}
        value={productId === '' ? null : productId}
        invalid={problem !== undefined}
        disabled={disabled}
        onChange={(id) => {
          onChange(id === null ? null : { product_id: id });
        }}
      />
      {variants.data && variants.data.items.length > 1 ? (
        <Select
          aria-label={t(m.fields.variant)}
          value={variantId}
          disabled={disabled}
          onValueChange={(next) => {
            onChange({ product_id: productId, ...(next === '' ? {} : { variant_id: next }) });
          }}
          options={[
            { value: '', label: t(m.fields.variantAny) },
            ...variants.data.items.map((variant) => ({
              value: variant.id,
              label: variant.name ?? variant.sku ?? variant.id,
            })),
          ]}
        />
      ) : null}
    </FieldFrame>
  );
}

type Source = 'manual' | 'collection' | 'category';
const SOURCES: readonly Source[] = ['manual', 'collection', 'category'];
const MAX_PRODUCTS = 24;

/** §8.2 `product_list`: products chosen one by one, or those of a collection or a category. */
export function ProductListField(props: Props) {
  const { path, label, help, spec, value, onChange, disabled, problems, env } = props;
  const t = useT();
  const id = useId();
  const current = recordOf(value);
  const source = textValue(current['source']) as Source | '';
  const allowed = spec['sources'] === undefined ? SOURCES : listOption(spec['sources']);
  const max = numberOption(spec['max']) ?? MAX_PRODUCTS;
  const sorts = listOption(spec['sorts']);
  const ids = listOption(current['product_ids']);
  const limit = current['limit'];
  const labels: Record<Source, string> = {
    manual: t(m.fields.productsManual),
    collection: t(m.fields.productsCollection),
    category: t(m.fields.productsCategory),
  };
  const patch = (next: Record<string, unknown>) => {
    onChange({ ...current, ...next });
  };
  return (
    <FieldFrame
      label={label}
      required={spec['required'] === true}
      help={help}
      problem={problemOf(problems, path, ['.limit'])}
    >
      <div className="border-border flex flex-col gap-3 rounded-md border p-3">
        <Select
          aria-label={t(m.fields.productsFrom)}
          value={source}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === '') onChange(null);
            else {
              onChange({
                source: next,
                limit: typeof limit === 'number' ? limit : max,
                ...(next === 'manual' ? { product_ids: [] } : {}),
              });
            }
          }}
          options={[
            { value: '', label: t(m.fields.none) },
            ...SOURCES.filter((entry) => allowed.includes(entry)).map((entry) => ({
              value: entry,
              label: labels[entry],
            })),
          ]}
        />
        {source === 'manual' ? (
          <ProductChoice
            ids={ids}
            max={max}
            disabled={disabled}
            env={env}
            onChange={(next) => {
              // Everything chosen shows: the limit is for collections and categories.
              patch({ product_ids: next, limit: max });
            }}
          />
        ) : null}
        {source === 'collection' || source === 'category' ? (
          <>
            <EntityField
              type={source}
              label={t(m.entities[source])}
              client={env.client}
              value={textValue(current[`${source}_id`]) || null}
              removable={false}
              disabled={disabled}
              onChange={(next) => {
                patch({ [`${source}_id`]: next ?? undefined });
              }}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <FieldFrame
                id={`${id}-limit`}
                label={t(m.fields.productsLimit)}
                problem={problems[`${path}.limit`]}
              >
                <Input
                  id={`${id}-limit`}
                  inputMode="numeric"
                  className="num"
                  value={typeof limit === 'number' ? String(limit) : textValue(limit)}
                  disabled={disabled}
                  onChange={(event) => {
                    const text = event.target.value.trim();
                    patch({ limit: /^\d+$/.test(text) ? Number(text) : text });
                  }}
                />
              </FieldFrame>
              {sorts.length === 0 ? null : (
                <FieldFrame id={`${id}-sort`} label={t(m.fields.productsSort)}>
                  <Select
                    id={`${id}-sort`}
                    value={textValue(current['sort'])}
                    disabled={disabled}
                    onValueChange={(next) => {
                      patch({ sort: next === '' ? undefined : next });
                    }}
                    options={[
                      { value: '', label: t(m.fields.productsSortDefault) },
                      ...sorts.map((sort) => ({ value: sort, label: humanize(sort) })),
                    ]}
                  />
                </FieldFrame>
              )}
            </div>
          </>
        ) : null}
      </div>
    </FieldFrame>
  );
}

function moved(ids: readonly string[], index: number, by: -1 | 1): string[] {
  const next = [...ids];
  const [id] = next.splice(index, 1);
  if (id !== undefined) next.splice(index + by, 0, id);
  return next;
}

/** The chosen products in the order the shop shows them. */
function ProductChoice({
  ids,
  max,
  disabled,
  env,
  onChange,
}: {
  ids: readonly string[];
  max: number;
  disabled: boolean;
  env: FieldEnv;
  onChange: (ids: string[]) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const search = targetSearch(env.client, 'product');
  const names = useEntityNames(
    env.client,
    ids.map((id) => ({ type: 'product', id })),
  );
  return (
    <div className="flex flex-col gap-2">
      {ids.length === 0 ? null : (
        <ol className="flex flex-col gap-1">
          {ids.map((id, index) => {
            const name = names.get(id) ?? id;
            return (
              <li key={id} className="bg-subtle flex items-center gap-1 rounded px-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {disabled ? null : (
                  <>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={t(m.zones.moveUp, { name })}
                      onClick={() => {
                        onChange(moved(ids, index, -1));
                      }}
                    >
                      <ChevronUp className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={index === ids.length - 1}
                      aria-label={t(m.zones.moveDown, { name })}
                      onClick={() => {
                        onChange(moved(ids, index, 1));
                      }}
                    >
                      <ChevronDown className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t(m.zones.remove, { name })}
                      onClick={() => {
                        onChange(ids.filter((entry) => entry !== id));
                      }}
                    >
                      <X className="size-4" />
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {disabled || ids.length >= max ? null : (
        <EntityPicker
          label={t(m.fields.productsAdd)}
          placeholder={t(m.fields.productsAdd)}
          queryKey={['layout-target', 'product', ...ids]}
          search={async (text, signal) =>
            (await search(text, signal)).filter((option) => !ids.includes(option.id))
          }
          value={[]}
          onChange={(picked) => {
            const option = picked[0];
            if (!option) return;
            queryClient.setQueryData(entityNameKey(env.client, 'product', option.id), option.label);
            onChange([...ids, option.id]);
          }}
        />
      )}
      <p className="text-muted-fg num text-xs">
        {t(m.fields.productsCount, { count: ids.length, max })}
      </p>
    </div>
  );
}
