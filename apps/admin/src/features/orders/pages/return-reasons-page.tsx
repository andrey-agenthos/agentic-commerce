import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  RESTOCK_DECISION_VALUES,
  RETURN_REASON_APPLIES_TO_VALUES,
  RETURN_REASON_FAULT_VALUES,
  returnReasonCreate,
  returnReasonDelete,
  returnReasonTranslate,
  returnReasonUpdate,
  type ReturnReason,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { DataTable, DataTableBar, DataTablePage } from '../../../shared/list';
import { TranslationRows } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Input,
  PageHeader,
  Select,
  Sheet,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
} from '../../../shared/ui';
import { allReturnReasonsQuery } from '../api/queries';
import { reasonMessages as m } from '../lib/settings-messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Tab = 'return' | 'refund' | 'all';
type AppliesTo = (typeof RETURN_REASON_APPLIES_TO_VALUES)[number];
type Fault = (typeof RETURN_REASON_FAULT_VALUES)[number];
type Restock = (typeof RESTOCK_DECISION_VALUES)[number];
type Form = {
  code: string;
  name: string;
  description: string;
  applies_to: AppliesTo;
  fault: Fault;
  requires_comment: boolean;
  requires_photo: boolean;
  default_restock_decision: Restock;
  is_customer_selectable: boolean;
  is_active: boolean;
  sort: string;
};

const EMPTY: Form = {
  code: '',
  name: '',
  description: '',
  applies_to: 'return',
  fault: 'customer',
  requires_comment: false,
  requires_photo: false,
  default_restock_decision: 'restock',
  is_customer_selectable: true,
  is_active: true,
  sort: '0',
};

const formOf = (reason: ReturnReason): Form => ({
  code: reason.code,
  name: reason.name,
  description: reason.description ?? '',
  applies_to: reason.applies_to,
  fault: reason.fault,
  requires_comment: reason.requires_comment,
  requires_photo: reason.requires_photo,
  default_restock_decision: reason.default_restock_decision,
  is_customer_selectable: reason.is_customer_selectable,
  is_active: reason.is_active,
  sort: String(reason.sort),
});

const shows = (tab: Tab, reason: ReturnReason) =>
  tab === 'all' || reason.applies_to === tab || reason.applies_to === 'both';

/** F18 §12.10: Settings › Orders & fulfillment › Return & refund reasons. */
export function ReturnReasonsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: reasons } = useSuspenseQuery(allReturnReasonsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const writable = can(dashboard.permissions, 'returns:settings');
  const [tab, setTab] = useState<Tab>('return');
  const [editing, setEditing] = useState<ReturnReason | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ReturnReason | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [inUse, setInUse] = useState<ReturnReason | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['return_reason.list'] });
  const remove = async (reason: ReturnReason) => {
    setProblem(null);
    setInUse(null);
    try {
      await callOperation(client, returnReasonDelete, { id: reason.id });
      await refresh();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'DEPENDENCY') setInUse(reason);
      else setProblem(first?.message ?? t(m.failed));
    }
  };
  const deactivate = async (reason: ReturnReason) => {
    setInUse(null);
    try {
      await callOperation(client, returnReasonUpdate, {
        id: reason.id,
        is_active: false,
      });
      await refresh();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    }
  };

  const yes = (value: boolean) => (value ? t(m.yes) : '');
  const shown = reasons.items.filter((reason) => shows(tab, reason));
  return (
    <DataTablePage>
      <PageHeader
        title={t(m.title)}
        actions={
          writable ? (
            <Button
              variant="primary"
              onClick={() => {
                setEditing('new');
              }}
            >
              {t(m.add)}
            </Button>
          ) : null
        }
      />
      <DataTableBar>
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value as Tab);
          }}
        >
          <TabsList aria-label={t(m.title)}>
            <TabsTrigger value="return">{t(m.tabs.return)}</TabsTrigger>
            <TabsTrigger value="refund">{t(m.tabs.refund)}</TabsTrigger>
            <TabsTrigger value="all">{t(m.tabs.all)}</TabsTrigger>
          </TabsList>
        </Tabs>
      </DataTableBar>
      {inUse ? (
        <p
          role="alert"
          className="bg-warn-bg text-warn-fg flex items-center gap-2 px-4 py-2 text-sm"
        >
          {t(m.inUse)}
          <Button onClick={() => void deactivate(inUse)}>{t(m.deactivate)}</Button>
        </p>
      ) : null}
      {problem ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      <DataTable label={t(m.title)} count={shown.length}>
        <thead>
          <tr>
            <th>{t(m.columns.name)}</th>
            <th>{t(m.columns.code)}</th>
            <th>{t(m.columns.fault)}</th>
            <th>{t(m.columns.comment)}</th>
            <th>{t(m.columns.photo)}</th>
            <th>{t(m.columns.restock)}</th>
            <th>{t(m.columns.selectable)}</th>
            <th>{t(m.columns.active)}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.map((reason) => (
            <tr key={reason.id}>
              <td>
                <span className="font-medium">{reason.name}</span>
              </td>
              <td className="num">{reason.code}</td>
              <td>{t(m.fault[reason.fault])}</td>
              <td>{yes(reason.requires_comment)}</td>
              <td>{yes(reason.requires_photo)}</td>
              <td>{t(m.restock[reason.default_restock_decision])}</td>
              <td>{yes(reason.is_customer_selectable)}</td>
              <td>{yes(reason.is_active)}</td>
              <td className="text-right">
                {writable ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditing(reason);
                      }}
                    >
                      {t(m.edit)}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setDeleting(reason);
                      }}
                    >
                      {t(m.delete)}
                    </Button>
                  </>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </DataTable>
      {editing ? (
        <ReasonSheet
          key={editing === 'new' ? 'new' : `${editing.id}-${String(editing.version)}`}
          reason={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={async () => {
            setEditing(null);
            await refresh();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.deleteTitle)}
        body={t(m.deleteBody)}
        confirmLabel={t(m.delete)}
        destructive
        onConfirm={() => {
          const reason = deleting;
          setDeleting(null);
          if (reason) void remove(reason);
        }}
      />
    </DataTablePage>
  );
}

function ReasonSheet({
  reason,
  onClose,
  onSaved,
}: {
  reason: ReturnReason | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const client = { ...router.options.context.api, environmentId };
  const [form, setForm] = useState<Form>(reason ? formOf(reason) : EMPTY);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: dashboard } = useSuspenseQuery(
    dashboardContextQuery(router.options.context.api, environmentId),
  );
  const translatable = dashboard.content_locales.filter(
    (locale) => locale !== dashboard.default_locale,
  );
  const [translations, setTranslations] = useState(() =>
    (reason?.translations ?? []).map((entry) => ({
      locale: entry.locale,
      name: entry.name ?? '',
      description: entry.description ?? '',
    })),
  );
  /** The languages that changed, a removed one with empty texts. */
  const changedTranslations = () => {
    const before = new Map((reason?.translations ?? []).map((entry) => [entry.locale, entry]));
    const now = new Map(translations.map((entry) => [entry.locale, entry]));
    return [...new Set([...before.keys(), ...now.keys()])].flatMap((locale) => {
      const name = now.get(locale)?.name.trim() ?? '';
      const description = now.get(locale)?.description.trim() ?? '';
      const old = before.get(locale);
      // An outdated one that was looked at and kept is written again: it is current now.
      const same = name === (old?.name ?? '') && description === (old?.description ?? '');
      return same && old?.is_outdated !== true
        ? []
        : [{ locale, name: name || null, description: description || null }];
    });
  };
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    setBusy(true);
    try {
      await action();
      await onSaved();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    } finally {
      setBusy(false);
    }
  };
  const fields = {
    name: form.name.trim(),
    description: form.description.trim() === '' ? null : form.description.trim(),
    applies_to: form.applies_to,
    fault: form.fault,
    requires_comment: form.requires_comment,
    requires_photo: form.requires_photo,
    default_restock_decision: form.default_restock_decision,
    is_customer_selectable: form.is_customer_selectable,
    is_active: form.is_active,
    sort: Number.isInteger(Number(form.sort)) ? Number(form.sort) : 0,
  };
  const save = () =>
    run(async () => {
      const saved = reason
        ? await callOperation(client, returnReasonUpdate, { id: reason.id, ...fields })
        : await callOperation(client, returnReasonCreate, { code: form.code.trim(), ...fields });
      for (const translation of changedTranslations()) {
        await callOperation(client, returnReasonTranslate, { id: saved.id, ...translation });
      }
    });
  const toggle = (
    key: 'requires_comment' | 'requires_photo' | 'is_customer_selectable' | 'is_active',
    label: string,
  ) => (
    <label className="flex items-center gap-2">
      <Checkbox
        checked={form[key]}
        onCheckedChange={(checked) => {
          set(key, checked);
        }}
      />
      {label}
    </label>
  );

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      title={reason ? t(m.edit) : t(m.add)}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t(m.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={busy || fields.name === '' || (!reason && form.code.trim() === '')}
            onClick={() => void save()}
          >
            {t(m.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          {t(m.columns.code)}
          <Input
            disabled={reason !== null}
            value={form.code}
            onChange={(event) => {
              set('code', event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t(m.columns.name)}
          <Input
            value={form.name}
            maxLength={100}
            onChange={(event) => {
              set('name', event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t(m.fields.description)}
          <Textarea
            value={form.description}
            maxLength={500}
            onChange={(event) => {
              set('description', event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t(m.fields.appliesTo)}
          <Select
            value={form.applies_to}
            onValueChange={(value) => {
              set('applies_to', value as AppliesTo);
            }}
            options={RETURN_REASON_APPLIES_TO_VALUES.map((value) => ({
              value,
              label: t(m.appliesTo[value]),
            }))}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t(m.columns.fault)}
          <Select
            value={form.fault}
            onValueChange={(value) => {
              set('fault', value as Fault);
            }}
            options={RETURN_REASON_FAULT_VALUES.map((value) => ({
              value,
              label: t(m.fault[value]),
            }))}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t(m.columns.restock)}
          <Select
            value={form.default_restock_decision}
            onValueChange={(value) => {
              set('default_restock_decision', value as Restock);
            }}
            options={RESTOCK_DECISION_VALUES.map((value) => ({
              value,
              label: t(m.restock[value]),
            }))}
          />
        </label>
        {translatable.length > 0 || translations.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">{t(m.fields.translations)}</legend>
            <TranslationRows
              value={translations}
              onChange={setTranslations}
              fields={[
                { name: 'name', label: t(m.columns.name), max: 100 },
                { name: 'description', label: t(m.fields.description), max: 500 },
              ]}
              locales={translatable}
              outdated={
                new Set(
                  (reason?.translations ?? []).flatMap((entry) =>
                    entry.is_outdated ? [entry.locale] : [],
                  ),
                )
              }
              empty={m.fields.noTranslations}
            />
          </fieldset>
        ) : null}
        {toggle('requires_comment', t(m.columns.comment))}
        {toggle('requires_photo', t(m.columns.photo))}
        {toggle('is_customer_selectable', t(m.columns.selectable))}
        {toggle('is_active', t(m.columns.active))}
        <label className="flex flex-col gap-1">
          {t(m.columns.sort)}
          <Input
            inputMode="numeric"
            value={form.sort}
            onChange={(event) => {
              set('sort', event.target.value);
            }}
          />
        </label>
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
