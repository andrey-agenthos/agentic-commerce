import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  TAX_RATE_CATEGORIES,
  taxClassCreate,
  taxClassDelete,
  taxClassSetDefault,
  taxClassUpdate,
  taxRateDelete,
  taxRatePrefillEu,
  taxRateUpsert,
  type TaxClass,
  type TaxRate,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Dialog,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  inputClass,
} from '../../../shared/ui';
import { SimulatorTab } from '../components/simulator-tab';
import { taxClassesQuery, taxRatesQuery } from '../api/queries';
import { taxMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/taxes');
const TABS = ['classes', 'rates', 'simulator'] as const;
const DEFAULT_COLUMN = 'default';

type ClassForm = {
  id: string | null;
  name: string;
  code: string;
  description: string;
  rate_category: TaxClass['rate_category'];
};

const EMPTY_FORM: ClassForm = {
  id: null,
  name: '',
  code: '',
  description: '',
  rate_category: 'custom',
};

/** The rate shown for a cell: the row valid today (no window, or a window around today). */
function currentRate(rows: TaxRate[], today: string): TaxRate | undefined {
  return rows.find(
    (row) =>
      row.subdivision_code === null &&
      (row.valid_from === null || row.valid_from <= today) &&
      (row.valid_until === null || row.valid_until >= today),
  );
}

function scheduledChange(rows: TaxRate[], today: string): boolean {
  return rows.some(
    (row) => row.subdivision_code === null && row.valid_from !== null && row.valid_from > today,
  );
}

/** F12 §12.1 Taxes: the Tax classes and Countries & rates tabs (F12.1). */
export function TaxesPage() {
  const t = useT();
  const router = useRouter();
  const navigate = storeRoute.useNavigate();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { tab } = storeRoute.useSearch();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: classes } = useSuspenseQuery(taxClassesQuery(api, environmentId));
  const { data: rates } = useSuspenseQuery(taxRatesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'taxes:write');
  const today = new Date().toISOString().slice(0, 10);

  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<ClassForm | null>(null);
  const [removing, setRemoving] = useState<TaxClass | null>(null);
  const [reassignTo, setReassignTo] = useState('');
  const [prefilling, setPrefilling] = useState(false);
  const [prefillClasses, setPrefillClasses] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [newCountry, setNewCountry] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: taxClassesQuery(api, environmentId).queryKey }),
      queryClient.invalidateQueries({ queryKey: taxRatesQuery(api, environmentId).queryKey }),
    ]);
  };
  const failure = (error: unknown) => {
    setProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
  };

  const save = useMutation({
    mutationFn: (value: ClassForm) => {
      const fields = {
        name: value.name.trim(),
        description: value.description.trim() === '' ? null : value.description.trim(),
        rate_category: value.rate_category,
      };
      return value.id === null
        ? callOperation(client, taxClassCreate, {
            ...fields,
            ...(value.code.trim() === '' ? {} : { code: value.code.trim() }),
          })
        : callOperation(client, taxClassUpdate, {
            id: value.id,
            ...fields,
            ...(value.code.trim() === '' ? {} : { code: value.code.trim() }),
          });
    },
    onSuccess: async () => {
      await refresh();
      setForm(null);
    },
    onError: failure,
  });
  const makeDefault = useMutation({
    mutationFn: (id: string) => callOperation(client, taxClassSetDefault, { id }),
    onSuccess: refresh,
    onError: failure,
  });
  const remove = useMutation({
    mutationFn: (row: TaxClass) =>
      callOperation(client, taxClassDelete, {
        id: row.id,
        ...(reassignTo === '' ? {} : { reassign_to_tax_class_id: reassignTo }),
      }),
    onSuccess: async () => {
      await refresh();
      setRemoving(null);
    },
    onError: failure,
  });
  const upsert = useMutation({
    mutationFn: (item: { class_id: string | null; country: string; rate: string }) =>
      callOperation(client, taxRateUpsert, {
        items: [{ tax_class_id: item.class_id, country_code: item.country, rate: item.rate }],
      }),
    onSuccess: refresh,
    onError: failure,
  });
  const clear = useMutation({
    mutationFn: (item: { class_id: string | null; country: string; valid_from: string | null }) =>
      callOperation(client, taxRateDelete, {
        items: [
          {
            tax_class_id: item.class_id,
            country_code: item.country,
            valid_from: item.valid_from,
          },
        ],
      }),
    onSuccess: refresh,
    onError: failure,
  });
  const prefill = useMutation({
    mutationFn: () =>
      callOperation(client, taxRatePrefillEu, {
        tax_class_ids: prefillClasses,
        overwrite,
      }),
    onSuccess: async (result) => {
      setNotice(
        [
          t(m.prefill.result, { written: result.written, skipped: result.skipped }),
          result.fallbacks.length > 0
            ? t(m.prefill.fallbacks, { count: result.fallbacks.length })
            : '',
        ]
          .filter((part) => part !== '')
          .join(' · '),
      );
      await refresh();
      setPrefilling(false);
    },
    onError: failure,
  });

  // Rows of the matrix: every country with a rate, then the one the user is adding.
  const byCell = new Map<string, TaxRate[]>();
  for (const row of rates.items) {
    const key = `${row.country_code}:${row.tax_class_id ?? DEFAULT_COLUMN}`;
    byCell.set(key, [...(byCell.get(key) ?? []), row]);
  }
  const countries = [...new Set(rates.items.map((row) => row.country_code))].sort();
  if (/^[A-Z]{2}$/.test(newCountry) && !countries.includes(newCountry)) countries.push(newCountry);
  const columns: { key: string; id: string | null; label: string }[] = [
    { key: DEFAULT_COLUMN, id: null, label: t(m.rates.defaultColumn) },
    ...classes.items
      .filter((row) => row.rate_category !== 'not_taxable')
      .map((row) => ({ key: row.id, id: row.id, label: row.name })),
  ];
  const regionCount = (country: string) =>
    rates.items.filter((row) => row.country_code === country && row.subdivision_code !== null)
      .length;

  const commit = (country: string, column: (typeof columns)[number], value: string) => {
    const cell = byCell.get(`${country}:${column.key}`) ?? [];
    const existing = currentRate(cell, today);
    const trimmed = value.trim();
    setEdits((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => key !== `${country}:${column.key}`),
      ),
    );
    if (trimmed === '') {
      if (existing) {
        clear.mutate({ class_id: column.id, country, valid_from: existing.valid_from });
      }
      return;
    }
    const number = Number(trimmed);
    if (!Number.isFinite(number) || number < 0 || number > 100) {
      setProblem(t(m.rates.invalid));
      return;
    }
    if (existing && Number(existing.rate) === number) return;
    setProblem(null);
    upsert.mutate({ class_id: column.id, country, rate: trimmed });
  };

  const openCreate = () => {
    setProblem(null);
    setForm(EMPTY_FORM);
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            tab === 'rates' ? (
              <Button
                variant="primary"
                onClick={() => {
                  setProblem(null);
                  setPrefillClasses(classes.items.map((row) => row.id));
                  setOverwrite(false);
                  setPrefilling(true);
                }}
              >
                {t(m.actions.prefill)}
              </Button>
            ) : (
              <Button variant="primary" onClick={openCreate}>
                {t(m.actions.create)}
              </Button>
            )
          ) : null
        }
      >
        <Tabs
          value={tab}
          onValueChange={(value) => {
            void navigate({
              search: {
                tab: value === 'rates' || value === 'simulator' ? value : 'classes',
              },
            });
          }}
        >
          <TabsList>
            {TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {problem && form === null && removing === null ? (
        <p role="alert" className="text-bad-fg px-6 pt-4 text-sm">
          {problem}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="px-6 pt-4 text-sm">
          {notice}
        </p>
      ) : null}
      {!canWrite ? <p className="text-muted-fg px-6 pt-4 text-sm">{t(m.readOnly)}</p> : null}

      {tab === 'simulator' ? <SimulatorTab classes={classes.items} /> : null}

      {tab === 'rates' ? (
        <section className="p-6">
          {rates.items.length === 0 && countries.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.rates.empty)}</p>
          ) : null}
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th scope="col">{t(m.rates.country)}</th>
                {columns.map((column) => (
                  <th key={column.key} scope="col">
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {countries.map((country) => (
                <tr key={country} className="border-border border-t">
                  <th scope="row" className="num py-2 text-left font-medium">
                    {country}
                    {regionCount(country) > 0 ? (
                      <span className="text-muted-fg ml-2 text-xs">
                        {t(m.rates.regions, { count: regionCount(country) })}
                      </span>
                    ) : null}
                  </th>
                  {columns.map((column) => {
                    const cell = byCell.get(`${country}:${column.key}`) ?? [];
                    const shown = currentRate(cell, today);
                    const editKey = `${country}:${column.key}`;
                    const value = edits[editKey] ?? (shown ? String(Number(shown.rate)) : '');
                    return (
                      <td key={column.key} className="py-1 pr-2">
                        <input
                          aria-label={t(m.rates.cell, { country, column: column.label })}
                          className={`${inputClass} num w-24`}
                          inputMode="decimal"
                          value={value}
                          disabled={!canWrite}
                          onChange={(event) => {
                            setEdits({ ...edits, [editKey]: event.target.value });
                          }}
                          onBlur={(event) => {
                            if (edits[editKey] !== undefined)
                              commit(country, column, event.target.value);
                          }}
                        />
                        {shown?.source === 'eu_reference' ? (
                          <StatusBadge tone="info">{t(m.rates.euReference)}</StatusBadge>
                        ) : null}
                        {scheduledChange(cell, today) ? (
                          <StatusBadge tone="warn">{t(m.rates.scheduled)}</StatusBadge>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {canWrite ? (
            <div className="mt-4 flex items-center gap-2">
              <input
                aria-label={t(m.rates.countryCode)}
                className={`${inputClass} w-24`}
                maxLength={2}
                placeholder="PL"
                value={newCountry}
                onChange={(event) => {
                  setNewCountry(event.target.value.toUpperCase());
                }}
              />
              <span className="text-muted-fg text-xs">{t(m.actions.addCountry)}</span>
            </div>
          ) : null}
        </section>
      ) : tab === 'classes' ? (
        <section className="p-6">
          {classes.items.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.classes.empty)}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-fg text-left">
                  <th scope="col">{t(m.classes.name)}</th>
                  <th scope="col">{t(m.classes.code)}</th>
                  <th scope="col">{t(m.classes.category)}</th>
                  <th scope="col">{t(m.classes.usedBy)}</th>
                  {canWrite ? <th scope="col" /> : null}
                </tr>
              </thead>
              <tbody>
                {classes.items.map((row) => (
                  <tr key={row.id} className="border-border border-t">
                    <td className="py-2">
                      {row.name}
                      {row.is_default ? (
                        <StatusBadge tone="info">{t(m.classes.defaultBadge)}</StatusBadge>
                      ) : null}
                    </td>
                    <td className="num">{row.code}</td>
                    <td>{t(m.categories[row.rate_category])}</td>
                    <td>
                      {t(m.classes.usage, {
                        productTypes: row.usage.product_types,
                        products: row.usage.products,
                        shippingMethods: row.usage.shipping_methods,
                      })}
                    </td>
                    {canWrite ? (
                      <td className="flex gap-2 py-1">
                        <Button
                          onClick={() => {
                            setProblem(null);
                            setForm({
                              id: row.id,
                              name: row.name,
                              code: row.code,
                              description: row.description ?? '',
                              rate_category: row.rate_category,
                            });
                          }}
                        >
                          {t(m.actions.edit)}
                        </Button>
                        {!row.is_default && row.rate_category !== 'not_taxable' ? (
                          <Button
                            onClick={() => {
                              setProblem(null);
                              makeDefault.mutate(row.id);
                            }}
                          >
                            {t(m.actions.setDefault)}
                          </Button>
                        ) : null}
                        {!row.is_default ? (
                          <Button
                            onClick={() => {
                              setProblem(null);
                              setReassignTo('');
                              setRemoving(row);
                            }}
                          >
                            {t(m.actions.delete)}
                          </Button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}

      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) setForm(null);
        }}
        title={t(form?.id ? m.form.editTitle : m.form.createTitle)}
        footer={
          <Button
            variant="primary"
            disabled={save.isPending || (form?.name.trim() ?? '') === ''}
            onClick={() => {
              if (!form) return;
              setProblem(null);
              save.mutate(form);
            }}
          >
            {t(m.actions.save)}
          </Button>
        }
      >
        {form ? (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.name)}
              <input
                className={inputClass}
                value={form.name}
                onChange={(event) => {
                  setForm({ ...form, name: event.target.value });
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.code)}
              <input
                className={inputClass}
                value={form.code}
                onChange={(event) => {
                  setForm({ ...form, code: event.target.value });
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.category)}
              <select
                className={inputClass}
                value={form.rate_category}
                onChange={(event) => {
                  setForm({
                    ...form,
                    rate_category: event.target.value as ClassForm['rate_category'],
                  });
                }}
              >
                {TAX_RATE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {t(m.categories[category])}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.description)}
              <input
                className={inputClass}
                value={form.description}
                onChange={(event) => {
                  setForm({ ...form, description: event.target.value });
                }}
              />
            </label>
            {problem ? (
              <p role="alert" className="text-bad-fg text-xs">
                {problem}
              </p>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.remove.title, { name: removing?.name ?? '' })}
        footer={
          <Button
            variant="primary"
            disabled={remove.isPending}
            onClick={() => {
              if (!removing) return;
              setProblem(null);
              remove.mutate(removing);
            }}
          >
            {t(m.actions.delete)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>{t(m.remove.body)}</p>
          <label className="flex flex-col gap-1 font-medium">
            {t(m.remove.reassign)}
            <select
              className={inputClass}
              value={reassignTo}
              onChange={(event) => {
                setReassignTo(event.target.value);
              }}
            >
              <option value="">{t(m.remove.choose)}</option>
              {classes.items
                .filter((row) => row.id !== removing?.id)
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
            </select>
          </label>
          {problem ? (
            <p role="alert" className="text-bad-fg text-xs">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>

      <Dialog
        open={prefilling}
        onOpenChange={setPrefilling}
        title={t(m.prefill.title)}
        footer={
          <Button
            variant="primary"
            disabled={prefill.isPending || prefillClasses.length === 0}
            onClick={() => {
              setProblem(null);
              prefill.mutate();
            }}
          >
            {t(m.prefill.run)}
          </Button>
        }
      >
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-medium">{t(m.prefill.classes)}</legend>
          {classes.items.map((row) => (
            <label key={row.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={prefillClasses.includes(row.id)}
                onChange={(event) => {
                  setPrefillClasses(
                    event.target.checked
                      ? [...prefillClasses, row.id]
                      : prefillClasses.filter((id) => id !== row.id),
                  );
                }}
              />
              {row.name}
            </label>
          ))}
          <label className="mt-2 flex items-center gap-2">
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(event) => {
                setOverwrite(event.target.checked);
              }}
            />
            {t(m.prefill.overwrite)}
          </label>
          {problem ? (
            <p role="alert" className="text-bad-fg text-xs">
              {problem}
            </p>
          ) : null}
        </fieldset>
      </Dialog>
    </>
  );
}
