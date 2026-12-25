import { callOperation } from '@commerce/api-client';
import { relationRuleCreate } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useState } from 'react';
import { UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  useToast,
} from '../../../shared/ui';
import { useCreateEntity } from '../../search-settings';
import { categorySearch } from '../api/queries';
import { merchandisingMessages } from '../lib/messages';
import { ruleMessages } from '../lib/rule-messages';
import {
  categoryMapRules,
  cellKey,
  DEFAULT_CELL_MAX,
  isCellMax,
  MAP_TYPES,
  type MapCells,
  type MapType,
} from '../lib/rule-templates';
import { messageOf } from './rule-dialogs';

const m = ruleMessages.map;
const b = ruleMessages.builder;
const typeLabel = merchandisingMessages.relations.typeLabel;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const without = (list: readonly PickerOption[], id: string) =>
  list.filter((option) => option.id !== id);

/**
 * §12.4 step 2: which category goes with which. Rows are source categories, columns target
 * categories, a cell holds the relation type and the most products per target category. Saving
 * creates the rules of the map as drafts. `pair` starts it with one source and target linked.
 */
export function CategoryMap({ pair }: { pair?: readonly [PickerOption, PickerOption] }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [sources, setSources] = useState<PickerOption[]>(pair ? [pair[0]] : []);
  const [targets, setTargets] = useState<PickerOption[]>(pair ? [pair[1]] : []);
  const [cells, setCells] = useState<MapCells>(
    pair
      ? { [cellKey(pair[0].id, pair[1].id)]: { type: 'complementary', max: DEFAULT_CELL_MAX } }
      : {},
  );
  const [output, setOutput] = useState<'active' | 'suggested'>('active');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useUnsavedGuard(sources.length + targets.length > 0 && !busy);
  const rules = categoryMapRules(sources, targets, cells, output);

  const setCell = (key: string, cell: MapCells[string] | null) => {
    setCells((previous) => ({
      ...Object.fromEntries(Object.entries(previous).filter(([other]) => other !== key)),
      ...(cell === null ? {} : { [key]: cell }),
    }));
  };

  const save = async () => {
    setProblem(null);
    const shown = sources.flatMap((source) =>
      targets.flatMap((target) => cells[cellKey(source.id, target.id)] ?? []),
    );
    if (!shown.every((cell) => isCellMax(cell.max))) {
      setProblem(t(m.badMax));
      return;
    }
    setBusy(true);
    let done = 0;
    try {
      for (const { body } of rules) {
        await callOperation({ ...api, environmentId }, relationRuleCreate, body);
        done += 1;
      }
    } catch (error) {
      // What was created leaves the table, so saving again does not repeat it.
      const created = new Set(rules.slice(0, done).flatMap((rule) => rule.cells));
      setCells((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([key]) => !created.has(key))),
      );
      setProblem(
        t(m.failed, {
          done,
          count: rules.length,
          message: messageOf(error) ?? t(ruleMessages.failed),
        }),
      );
      setBusy(false);
      return;
    }
    show({ message: t(m.created, { count: done }) });
    await queryClient.invalidateQueries({ queryKey: ['relation_rule.list'] });
    await router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/merchandising/rules',
      params,
      search: { template: 'category_map', status: 'draft' },
    });
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <>
            <Button asChild>
              <Link to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules" params={params}>
                {t(ruleMessages.back)}
              </Link>
            </Button>
            <Button
              variant="primary"
              disabled={busy || rules.length === 0}
              onClick={() => {
                void save();
              }}
            >
              {t(m.save)}
            </Button>
          </>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <p className="text-muted-fg max-w-3xl text-sm">{t(m.intro)}</p>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2">
          <CategoryPicker
            label={t(m.sources)}
            taken={sources}
            environmentId={environmentId}
            search={categorySearch(api, environmentId)}
            onPick={(option) => {
              setSources((previous) => [...without(previous, option.id), option]);
            }}
          />
          <CategoryPicker
            label={t(m.targets)}
            taken={targets}
            environmentId={environmentId}
            search={categorySearch(api, environmentId)}
            onPick={(option) => {
              setTargets((previous) => [...without(previous, option.id), option]);
            }}
          />
        </div>
        {sources.length === 0 || targets.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.empty)}</p>
        ) : (
          <div className="overflow-x-auto pb-1">
            <table className="text-sm" aria-label={t(m.title)}>
              <thead>
                <tr className="text-left align-bottom">
                  <th className="text-muted-fg py-2 pr-4 font-normal">{t(m.corner)}</th>
                  {targets.map((target) => (
                    <th key={target.id} scope="col" className="px-2 py-2 font-medium">
                      <Removable
                        option={target}
                        onRemove={() => {
                          setTargets((previous) => without(previous, target.id));
                        }}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sources.map((source) => (
                  <tr key={source.id} className="border-border border-t">
                    <th scope="row" className="py-2 pr-4 text-left font-medium">
                      <Removable
                        option={source}
                        onRemove={() => {
                          setSources((previous) => without(previous, source.id));
                        }}
                      />
                    </th>
                    {targets.map((target) => {
                      const key = cellKey(source.id, target.id);
                      const cell = cells[key];
                      const names = { source: source.label, target: target.label };
                      return (
                        <td key={target.id} className="px-2 py-2">
                          {source.id === target.id ? null : (
                            <div className="flex w-56 items-center gap-2">
                              <div className="min-w-0 flex-1">
                                <Select
                                  aria-label={t(m.cell, names)}
                                  value={cell?.type ?? ''}
                                  onValueChange={(value) => {
                                    setCell(
                                      key,
                                      value === ''
                                        ? null
                                        : {
                                            type: value as MapType,
                                            max: cell?.max ?? DEFAULT_CELL_MAX,
                                          },
                                    );
                                  }}
                                  options={[
                                    { value: '', label: t(m.none) },
                                    ...MAP_TYPES.map((type) => ({
                                      value: type,
                                      label: t(typeLabel[type]),
                                    })),
                                  ]}
                                />
                              </div>
                              {cell === undefined ? null : (
                                <div className="w-14">
                                  <Input
                                    aria-label={t(m.max, names)}
                                    className="num"
                                    inputMode="numeric"
                                    value={cell.max}
                                    aria-invalid={isCellMax(cell.max) ? undefined : true}
                                    onChange={(event) => {
                                      setCell(key, { ...cell, max: event.target.value });
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <span id="map-output" className="text-sm font-medium">
            {t(b.outputStatus)}
          </span>
          <RadioGroup
            aria-labelledby="map-output"
            className="flex gap-4"
            value={output}
            onValueChange={(value) => {
              setOutput(value as typeof output);
            }}
          >
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="active" />
              {t(b.outputActive)}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="suggested" />
              {t(b.outputSuggested)}
            </label>
          </RadioGroup>
        </div>
        {rules.length === 0 ? null : (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.count, { count: rules.length })}
          </p>
        )}
      </div>
      <UnsavedChangesDialog guard={guard} />
    </>
  );
}

function Removable({ option, onRemove }: { option: PickerOption; onRemove: () => void }) {
  const t = useT();
  return (
    <span className="flex items-center gap-1">
      {option.label}
      <Button
        variant="ghost"
        size="icon"
        aria-label={t(m.remove, { name: option.label })}
        onClick={onRemove}
      >
        <X className="size-3.5" />
      </Button>
    </span>
  );
}

/** Adds one category at a time; a missing one is created in a dialog (F25 §12.8.2). */
function CategoryPicker({
  label,
  taken,
  environmentId,
  search,
  onPick,
}: {
  label: string;
  taken: readonly PickerOption[];
  environmentId: string;
  search: (query: string, signal: AbortSignal) => Promise<PickerOption[]>;
  onPick: (option: PickerOption) => void;
}) {
  const { onCreate, dialog } = useCreateEntity('category', onPick);
  const ids = taken.map((option) => option.id);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <EntityPicker
        label={label}
        value={[]}
        queryKey={['merch-map-categories', environmentId, ids]}
        search={async (query, signal) =>
          (await search(query, signal)).filter((option) => !ids.includes(option.id))
        }
        {...(onCreate === undefined ? {} : { onCreate })}
        onChange={([option]) => {
          if (option) onPick(option);
        }}
      />
      {dialog}
    </div>
  );
}
