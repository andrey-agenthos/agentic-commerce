import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { brandList, categoryList, collectionList, productList, tagList } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { loyaltyMessages } from '../lib/messages';
import { SELECTOR_KEYS, type SelectorDraft, type SelectorKey } from '../lib/rule-draft';

const m = loyaltyMessages;
type Client = ApiClientOptions & { environmentId: string };
type Named = { id: string; name: string };

/** The list operation of each selector, narrowed by text or to known ids. */
async function find(
  client: Client,
  key: SelectorKey,
  input: { search?: string; filter?: string },
): Promise<Named[]> {
  const query = { first: 100, ...input };
  switch (key) {
    case 'product_ids':
      return (await callOperation(client, productList, query)).items;
    case 'category_ids':
      return (await callOperation(client, categoryList, query)).items;
    case 'brand_ids':
      return (await callOperation(client, brandList, query)).items;
    case 'collection_ids':
      return (await callOperation(client, collectionList, query)).items;
    case 'tag_ids':
      return (await callOperation(client, tagList, query)).items;
  }
}

/** Several products, categories, brands, collections or tags by name. */
export function SelectorPicker({
  client,
  field,
  label,
  ids,
  onChange,
}: {
  client: Client;
  field: SelectorKey;
  label: string;
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const names = useQuery({
    queryKey: ['loyalty-rule-selector', client.environmentId, field, 'names', ids],
    queryFn: () => find(client, field, { filter: JSON.stringify({ id: { in: ids } }) }),
    enabled: ids.length > 0,
    placeholderData: (previous) => previous,
  });
  const nameOf = new Map((names.data ?? []).map((item) => [item.id, item.name]));
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <EntityPicker
        label={label}
        multiple
        value={ids.map((id) => ({ id, label: nameOf.get(id) ?? id }))}
        queryKey={['loyalty-rule-selector', client.environmentId, field]}
        search={async (search) =>
          (await find(client, field, { search })).map((item) => ({
            id: item.id,
            label: item.name,
          }))
        }
        onChange={(options) => {
          onChange(options.map((option) => option.id));
        }}
      />
    </div>
  );
}

/** One side of the product selector (§5.6.1): products, categories, brands, collections, tags. */
export function RuleSelector({
  client,
  side,
  value,
  onChange,
}: {
  client: Client;
  side: 'include' | 'exclude';
  value: SelectorDraft;
  onChange: (value: SelectorDraft) => void;
}) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-3">
      {SELECTOR_KEYS.map((field) => (
        <SelectorPicker
          key={field}
          client={client}
          field={field}
          label={t(m.rules.selector[side][field])}
          ids={value[field]}
          onChange={(ids) => {
            onChange({ ...value, [field]: ids });
          }}
        />
      ))}
    </div>
  );
}
