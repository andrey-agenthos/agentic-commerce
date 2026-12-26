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
import { CountrySelect } from '../../../shared/inputs';
import { DataTable, DataTableBar, DataTablePage } from '../../../shared/list';
import {
  Button,
  Dialog,
  EmptyPanel,
  Checkbox,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import { ExemptionsTab } from '../components/exemptions-tab';
import { SimulatorTab } from '../components/simulator-tab';
import { VatTab } from '../components/vat-tab';
import { taxClassesQuery, taxRatesQuery } from '../api/queries';
import { exemptionMessages } from '../lib/exemption-messages';
import { taxMessages as m } from '../lib/messages';
import { TAX_TABS, type TaxTab } from '../lib/search';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/taxes');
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

/** F12 §12.1 Taxes: tax classes, country rates, VAT settings, exemptions and the simulator. */
export function TaxesPage() {
  const t = useT();
  const router = useRouter();
  const navigate = storeRoute.useNavigate();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const search = storeRoute.useSearch();
  const { tab } = search;
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: classes } = useSuspenseQuery(taxClassesQuery(api, environmentId));
  const { data: rates } = useSuspenseQuery(taxRatesQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'taxes:write');
  const canExempt = can(dashboard.permissions, 'taxes:exempt');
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
    <DataTablePage>
      <PageHeader
        title={t(m.title)}
        actions={
          tab === 'exemptions' ? (
            canExempt ? (
              <Button
                variant="primary"
                onClick={() => {
                  void navigate({ search: (previous) => ({ ...previous, item: 'new' }) });
                }}
              >
                {t(exemptionMessages.add)}
              </Button>
            ) : null
          ) : canWrite && tab !== 'vat' && tab !== 'simulator' ? (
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
            void navigate({ search: { tab: value as TaxTab } });
          }}
        >
          <TabsList>
            {TAX_TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {problem && form === null && removing === null ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      {notice ? (
        <DataTableBar>
          <p role="status">{notice}</p>
        </DataTableBar>
      ) : null}
      {!canWrite && (tab === 'classes' || tab === 'rates') ? (
        <DataTableBar>
          <p>{t(m.readOnly)}</p>
        </DataTableBar>
      ) : null}

      {tab === 'simulator' ? (
        <div className="bg-canvas min-h-0 flex-1 overflow-y-auto">
          <SimulatorTab classes={classes.items} />
        </div>
      ) : null}

      {tab === 'vat' ? (
        <div className="bg-canvas min-h-0 flex-1 overflow-y-auto">
          <VatTab
            client={client}
            classes={classes.items}
            canWrite={canWrite}
            canExempt={canExempt}
          />
        </div>
      ) : null}

      {tab === 'exemptions' ? (
        <ExemptionsTab
          client={client}
          search={search}
          onSearchChange={(patch) => {
            void navigate({ search: (previous) => ({ ...previous, ...patch }) });
          }}
          canExempt={canExempt}
          canReadCustomers={can(dashboard.permissions, 'customers:read')}
        />
      ) : null}

      {tab === 'rates' ? (
        <>
          {canWrite ? (
            <DataTableBar>
              <CountrySelect
                api={client}
                id="taxes-add-country"
                label={t(m.actions.addCountry)}
                placeholder={t(m.actions.addCountry)}
                value={newCountry}
                onChange={setNewCountry}
              />
              <p>{t(m.rates.addHelp)}</p>
            </DataTableBar>
          ) : null}
          <DataTable
            label={t(m.tabs.rates)}
            count={countries.length}
            empty={<EmptyPanel title={t(m.rates.empty)} />}
          >
            <thead>
              <tr>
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
                <tr key={country}>
                  <th scope="row" className="num">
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
                      <td key={column.key}>
                        <Input
                          aria-label={t(m.rates.cell, { country, column: column.label })}
                          className="num w-24"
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
          </DataTable>
        </>
      ) : tab === 'classes' ? (
        <DataTable
          label={t(m.tabs.classes)}
          count={classes.items.length}
          empty={<EmptyPanel title={t(m.classes.empty)} />}
        >
          <thead>
            <tr>
              <th scope="col">{t(m.classes.name)}</th>
              <th scope="col">{t(m.classes.code)}</th>
              <th scope="col">{t(m.classes.category)}</th>
              <th scope="col">{t(m.classes.usedBy)}</th>
              {canWrite ? <th scope="col" /> : null}
            </tr>
          </thead>
          <tbody>
            {classes.items.map((row) => (
              <tr key={row.id}>
                <td>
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
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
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
                        variant="ghost"
                        size="sm"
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
                        variant="ghost"
                        size="sm"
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
        </DataTable>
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
              <Input
                value={form.name}
                onChange={(event) => {
                  setForm({ ...form, name: event.target.value });
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.code)}
              <Input
                value={form.code}
                onChange={(event) => {
                  setForm({ ...form, code: event.target.value });
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.category)}
              <Select
                value={form.rate_category}
                onValueChange={(next) => {
                  setForm({
                    ...form,
                    rate_category: next as ClassForm['rate_category'],
                  });
                }}
                options={TAX_RATE_CATEGORIES.map((category) => ({
                  value: category,
                  label: t(m.categories[category]),
                }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t(m.classes.description)}
              <Input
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
            <Select
              value={reassignTo}
              onValueChange={setReassignTo}
              options={[
                { value: '', label: t(m.remove.choose) },
                ...classes.items
                  .filter((row) => row.id !== removing?.id)
                  .map((row) => ({ value: row.id, label: row.name })),
              ]}
            />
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
              <Checkbox
                checked={prefillClasses.includes(row.id)}
                onCheckedChange={(checked) => {
                  setPrefillClasses(
                    checked
                      ? [...prefillClasses, row.id]
                      : prefillClasses.filter((id) => id !== row.id),
                  );
                }}
              />
              {row.name}
            </label>
          ))}
          <label className="mt-2 flex items-center gap-2">
            <Checkbox checked={overwrite} onCheckedChange={setOverwrite} />
            {t(m.prefill.overwrite)}
          </label>
          {problem ? (
            <p role="alert" className="text-bad-fg text-xs">
              {problem}
            </p>
          ) : null}
        </fieldset>
      </Dialog>
    </DataTablePage>
  );
}
