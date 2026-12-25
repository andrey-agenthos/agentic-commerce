import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { categoryGet, RELATION_TYPE_VALUES } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Select, Switch } from '../../../shared/ui';
import { categorySearch } from '../api/queries';
import { merchandisingMessages } from '../lib/messages';
import { suggestionMessages as m } from '../lib/suggestion-messages';
import { SUGGESTION_AGES, type SuggestionsSearch } from '../lib/suggestion-search';

const relations = merchandisingMessages.relations;
const SCORES = ['0.25', '0.5', '0.75'] as const;
type Client = ApiClientOptions & { environmentId: string };

/** §12.3 filters of the inbox; the values live in the URL. */
export function SuggestionFilters({
  client,
  search,
  onSearch,
}: {
  client: Client;
  search: SuggestionsSearch;
  onSearch: (patch: Partial<SuggestionsSearch>) => void;
}) {
  const t = useT();
  const format = useFormat();
  return (
    <>
      <label className="flex w-56 flex-col gap-1 text-xs">
        {t(m.type)}
        <Select
          value={search.type ?? ''}
          onValueChange={(value) => {
            onSearch({ type: value === '' ? undefined : (value as SuggestionsSearch['type']) });
          }}
          options={[
            { value: '', label: t(m.any) },
            ...RELATION_TYPE_VALUES.map((value) => ({
              value,
              label: t(relations.typeLabel[value]),
            })),
          ]}
        />
      </label>
      <label className="flex w-32 flex-col gap-1 text-xs">
        {t(m.minScore)}
        <Select
          value={search.min_score === undefined ? '' : String(search.min_score)}
          onValueChange={(value) => {
            onSearch({ min_score: value === '' ? undefined : Number(value) });
          }}
          options={[
            { value: '', label: t(m.any) },
            ...SCORES.map((value) => ({ value, label: format.number(Number(value)) })),
          ]}
        />
      </label>
      <label className="flex w-40 flex-col gap-1 text-xs">
        {t(m.since)}
        <Select
          value={search.days === undefined ? '' : String(search.days)}
          onValueChange={(value) => {
            onSearch({ days: value === '' ? undefined : Number(value) });
          }}
          options={[
            { value: '', label: t(m.any) },
            ...SUGGESTION_AGES.map((days) => ({
              value: String(days),
              label: t(m.sinceDays, { days }),
            })),
          ]}
        />
      </label>
      <CategoryFilter
        client={client}
        label={t(m.sourceCategory)}
        value={search.source_category}
        onChange={(source_category) => {
          onSearch({ source_category });
        }}
      />
      <CategoryFilter
        client={client}
        label={t(m.targetCategory)}
        value={search.target_category}
        onChange={(target_category) => {
          onSearch({ target_category });
        }}
      />
      <label className="flex items-center gap-2 pb-2 text-xs">
        <Switch
          checked={search.group === 'product'}
          onCheckedChange={(on) => {
            onSearch({ group: on ? 'product' : undefined });
          }}
        />
        {t(m.grouped)}
      </label>
    </>
  );
}

/** One category by id from the URL; its name is read for the field. */
function CategoryFilter({
  client,
  label,
  value,
  onChange,
}: {
  client: Client;
  label: string;
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const category = useQuery({
    queryKey: [categoryGet.name, client.environmentId, value] as const,
    queryFn: ({ signal }) => callOperation(client, categoryGet, { id: value ?? '' }, { signal }),
    enabled: value !== undefined,
  });
  return (
    <div className="flex w-56 flex-col gap-1 text-xs">
      <span aria-hidden>{label}</span>
      <EntityPicker
        label={label}
        multiple
        value={value === undefined ? [] : [{ id: value, label: category.data?.name ?? value }]}
        queryKey={['merch-suggestion-category', client.environmentId]}
        search={categorySearch(client, client.environmentId)}
        onChange={(next) => {
          onChange(next.at(-1)?.id);
        }}
      />
    </div>
  );
}
