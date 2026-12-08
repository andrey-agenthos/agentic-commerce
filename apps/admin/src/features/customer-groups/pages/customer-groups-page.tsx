import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  customerGroupArchive,
  customerGroupCreate,
  customerGroupDelete,
  customerGroupPreviewRules,
  customerGroupRecompute,
  customerGroupUnarchive,
  customerGroupUpdate,
  type CustomerGroup,
  type GroupRules,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFieldArray, useForm, useWatch, type Control } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '../../../shared/ui';
import { customerGroupsQuery } from '../api/queries';
import { customerGroupsMessages as m } from '../lib/messages';
import {
  RULE_FIELDS,
  isFlag,
  needsValue,
  opsOf,
  rowsOf,
  rulesOf,
  type RuleField,
  type RuleRow,
} from '../lib/rules';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  name: string;
  slug: string;
  description: string;
  kind: 'static' | 'rule_based';
  is_storefront_visible: boolean;
  auto_assign_on_signup: boolean;
  match: 'all' | 'any';
  rows: RuleRow[];
};

const problemOf = (error: unknown) =>
  error instanceof ApiRequestError ? error.body?.errors[0] : undefined;

function RuleRowEditor({
  control,
  index,
  onChange,
  onRemove,
}: {
  control: Control<Values>;
  index: number;
  onChange: (row: RuleRow) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const row = useWatch({ control, name: `rows.${index}` });
  const ops = opsOf(row.field);
  return (
    <div className="grid grid-cols-[1.3fr_1fr_1.3fr_auto] items-center gap-2">
      <Select
        aria-label={t(m.rules.field)}
        value={row.field}
        onValueChange={(next) => {
          const field = next as RuleField;
          onChange({ field, op: opsOf(field)[0] ?? 'eq', value: isFlag(field) ? 'true' : '' });
        }}
        options={RULE_FIELDS.map((field) => ({ value: field, label: t(m.fieldNames[field]) }))}
      />
      <Select
        aria-label={t(m.rules.op)}
        value={row.op}
        onValueChange={(op) => {
          onChange({ ...row, op });
        }}
        options={ops.map((op) => ({ value: op, label: t(m.ops[op as keyof typeof m.ops]) }))}
      />
      {!needsValue(row.op) ? (
        <span />
      ) : isFlag(row.field) ? (
        <Select
          aria-label={t(m.rules.value)}
          value={row.value}
          onValueChange={(value) => {
            onChange({ ...row, value });
          }}
          options={[
            { value: 'true', label: t(m.rules.yes) },
            { value: 'false', label: t(m.rules.no) },
          ]}
        />
      ) : (
        <Input
          aria-label={t(m.rules.value)}
          value={row.value}
          onChange={(event) => {
            onChange({ ...row, value: event.target.value });
          }}
        />
      )}
      <Button size="sm" aria-label={t(m.rules.remove, { index: index + 1 })} onClick={onRemove}>
        {t(m.actions.delete)}
      </Button>
    </div>
  );
}

function GroupDialog({
  client,
  group,
  onClose,
  onSaved,
}: {
  client: ApiClientOptions;
  group: CustomerGroup | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  const [matching, setMatching] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<Values | null>(null);
  const initial = rowsOf(group?.rules ?? null);
  const { register, handleSubmit, control, setValue, formState } = useForm<Values>({
    defaultValues: {
      name: group?.name ?? '',
      slug: group?.slug ?? '',
      description: group?.description ?? '',
      kind: group?.kind ?? 'static',
      is_storefront_visible: group?.is_storefront_visible ?? false,
      auto_assign_on_signup: group?.auto_assign_on_signup ?? false,
      match: group?.rules?.match ?? 'all',
      rows: initial.rows,
    },
  });
  const rows = useFieldArray({ control, name: 'rows' });
  const kind = useWatch({ control, name: 'kind' });
  const match = useWatch({ control, name: 'match' });
  const visible = useWatch({ control, name: 'is_storefront_visible' });
  const autoAssign = useWatch({ control, name: 'auto_assign_on_signup' });
  const current = useWatch({ control, name: 'rows' });

  const rulesFor = (values: Values): GroupRules | undefined =>
    values.kind === 'rule_based' && !initial.nested
      ? rulesOf(values.match, values.rows)
      : undefined;

  const save = async (values: Values) => {
    setProblem(null);
    const rules = rulesFor(values);
    const body = {
      name: values.name.trim(),
      ...(values.slug === '' ? {} : { slug: values.slug }),
      description: values.description === '' ? null : values.description,
      is_storefront_visible: values.is_storefront_visible,
      ...(values.kind === 'static' ? { auto_assign_on_signup: values.auto_assign_on_signup } : {}),
      ...(rules ? { rules } : {}),
    };
    try {
      if (group) {
        await callOperation(client, customerGroupUpdate, {
          ...body,
          id: group.id,
          expected_version: group.version,
        });
      } else {
        await callOperation(client, customerGroupCreate, { ...body, kind: values.kind });
      }
      onSaved();
      onClose();
    } catch (error) {
      setProblem(problemOf(error)?.message ?? t(m.failed));
    }
  };

  const submit = handleSubmit(async (values) => {
    const rules = rulesFor(values);
    if (group && rules && JSON.stringify(rules) !== JSON.stringify(group.rules)) {
      setConfirming(values);
      return;
    }
    await save(values);
  });

  const preview = async () => {
    setProblem(null);
    try {
      const result = await callOperation(client, customerGroupPreviewRules, {
        rules: rulesOf(match, current),
      });
      setMatching(result.matching_count);
    } catch (error) {
      setMatching(null);
      setProblem(problemOf(error)?.message ?? t(m.failed));
    }
  };

  return (
    <>
      <Dialog
        open
        variant="large"
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={group ? t(m.editTitle, { name: group.name }) : t(m.createTitle)}
        footer={
          <>
            <Button onClick={onClose}>{t(m.actions.cancel)}</Button>
            <Button variant="primary" type="submit" form="customer-group-form">
              {t(m.actions.save)}
            </Button>
          </>
        }
      >
        <form
          id="customer-group-form"
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(m.fields.name)}</span>
            <Input
              aria-invalid={formState.errors.name ? true : undefined}
              {...register('name', { required: t(m.fields.nameRequired) })}
            />
            {formState.errors.name ? (
              <span role="alert" className="text-bad-fg text-xs">
                {formState.errors.name.message}
              </span>
            ) : null}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(m.fields.slug)}</span>
            <Input className="font-mono" {...register('slug')} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(m.fields.description)}</span>
            <Textarea rows={2} {...register('description')} />
          </label>
          {group ? null : (
            <div className="flex flex-col gap-2 text-sm">
              <span id="group-kind">{t(m.fields.kind)}</span>
              <RadioGroup
                aria-labelledby="group-kind"
                value={kind}
                onValueChange={(next) => {
                  setValue('kind', next as Values['kind']);
                }}
              >
                {(['static', 'rule_based'] as const).map((option) => (
                  <div key={option} className="flex items-start gap-2">
                    <RadioGroupItem id={`group-kind-${option}`} value={option} />
                    <span className="flex flex-col">
                      <label htmlFor={`group-kind-${option}`}>{t(m.kinds[option])}</label>
                      <span className="text-muted-fg text-xs">
                        {t(option === 'static' ? m.kinds.staticHint : m.kinds.ruleHint)}
                      </span>
                    </span>
                  </div>
                ))}
              </RadioGroup>
            </div>
          )}
          <div className="flex items-center gap-3 text-sm">
            <Switch
              id="group-visible"
              checked={visible}
              onCheckedChange={(next) => {
                setValue('is_storefront_visible', next);
              }}
            />
            <label htmlFor="group-visible">{t(m.fields.visible)}</label>
          </div>
          {kind === 'static' ? (
            <div className="flex items-center gap-3 text-sm">
              <Switch
                id="group-auto-assign"
                checked={autoAssign}
                onCheckedChange={(next) => {
                  setValue('auto_assign_on_signup', next);
                }}
              />
              <label htmlFor="group-auto-assign">{t(m.fields.autoAssign)}</label>
            </div>
          ) : initial.nested ? (
            <p className="text-muted-fg text-sm">{t(m.rules.nested)}</p>
          ) : (
            <fieldset className="border-border flex flex-col gap-2 rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">{t(m.rules.title)}</legend>
              <Select
                aria-label={t(m.rules.match)}
                value={match}
                onValueChange={(next) => {
                  setValue('match', next as Values['match']);
                }}
                options={[
                  { value: 'all', label: t(m.rules.matchAll) },
                  { value: 'any', label: t(m.rules.matchAny) },
                ]}
              />
              {rows.fields.map((field, index) => (
                <RuleRowEditor
                  key={field.id}
                  control={control}
                  index={index}
                  onChange={(row) => {
                    rows.update(index, row);
                  }}
                  onRemove={() => {
                    rows.remove(index);
                  }}
                />
              ))}
              <p className="text-muted-fg text-xs">{t(m.rules.valueHint)}</p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    rows.append({ field: 'orders_count', op: 'gte', value: '' });
                  }}
                >
                  {t(m.rules.add)}
                </Button>
                <Button
                  size="sm"
                  disabled={current.length === 0}
                  onClick={() => {
                    void preview();
                  }}
                >
                  {t(m.rules.preview)}
                </Button>
                {matching === null ? null : (
                  <span className="num text-sm" role="status">
                    {t(m.rules.matching, { count: matching })}
                  </span>
                )}
              </div>
            </fieldset>
          )}
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
        </form>
      </Dialog>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(m.rules.confirmTitle)}
        body={t(m.rules.confirmBody)}
        confirmLabel={t(m.rules.confirm)}
        onConfirm={() => {
          const values = confirming;
          setConfirming(null);
          if (values) void save(values);
        }}
      />
    </>
  );
}

/** `/customer-groups`: static and rule-based customer groups (F14 §12.4). */
export function CustomerGroupsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useSuspenseQuery(customerGroupsQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'customers:write');
  const canDelete = can(dashboard.permissions, 'customers:delete');
  const [editing, setEditing] = useState<CustomerGroup | 'new' | null>(null);
  const [deleting, setDeleting] = useState<{ group: CustomerGroup; force: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['customer_group.list'] });

  const act = async (run: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await run();
      await refresh();
    } catch (error) {
      setProblem(problemOf(error)?.message ?? t(m.failed));
    }
  };

  const remove = async (group: CustomerGroup, force: boolean) => {
    setProblem(null);
    try {
      await callOperation(client, customerGroupDelete, { id: group.id, force });
      await refresh();
    } catch (error) {
      if (!force && problemOf(error)?.code === 'DEPENDENCY') {
        setDeleting({ group, force: true });
        return;
      }
      setProblem(problemOf(error)?.message ?? t(m.failed));
    }
  };

  const statusOf = (group: CustomerGroup) => {
    if (group.status === 'archived')
      return <StatusBadge tone="neutral">{t(m.status.archived)}</StatusBadge>;
    if (group.recompute_status === 'failed')
      return <StatusBadge tone="bad">{t(m.status.failed)}</StatusBadge>;
    if (group.recompute_status === 'queued' || group.recompute_status === 'running')
      return <StatusBadge tone="info">{t(m.status[group.recompute_status])}</StatusBadge>;
    return <StatusBadge tone="ok">{t(m.status.active)}</StatusBadge>;
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                setEditing('new');
              }}
            >
              {t(m.create)}
            </Button>
          ) : null
        }
      />
      <div className="p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg mb-3 text-sm">
            {problem}
          </p>
        ) : null}
        {data.items.length === 0 ? (
          <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg border-border border-b text-left">
                <th className="py-2 font-medium">{t(m.columns.name)}</th>
                <th className="py-2 font-medium">{t(m.columns.kind)}</th>
                <th className="py-2 text-right font-medium">{t(m.columns.members)}</th>
                <th className="py-2 font-medium">{t(m.columns.status)}</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((group) => (
                <tr key={group.id} className="border-border h-11 border-b">
                  <td className="py-2">{group.name}</td>
                  <td className="py-2">{t(m.kinds[group.kind])}</td>
                  <td className="num py-2 text-right">{group.member_count}</td>
                  <td className="py-2">{statusOf(group)}</td>
                  <td className="py-2">
                    <div className="flex justify-end gap-1">
                      {canWrite ? (
                        <>
                          <Button
                            size="sm"
                            onClick={() => {
                              setEditing(group);
                            }}
                          >
                            {t(m.actions.edit)}
                          </Button>
                          {group.kind === 'rule_based' && group.status === 'active' ? (
                            <Button
                              size="sm"
                              onClick={() => {
                                void act(() =>
                                  callOperation(client, customerGroupRecompute, { id: group.id }),
                                );
                              }}
                            >
                              {t(m.actions.recompute)}
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            onClick={() => {
                              void act(() =>
                                callOperation(
                                  client,
                                  group.status === 'active'
                                    ? customerGroupArchive
                                    : customerGroupUnarchive,
                                  { id: group.id },
                                ),
                              );
                            }}
                          >
                            {t(group.status === 'active' ? m.actions.archive : m.actions.unarchive)}
                          </Button>
                        </>
                      ) : null}
                      {canDelete ? (
                        <Button
                          size="sm"
                          onClick={() => {
                            setDeleting({ group, force: false });
                          }}
                        >
                          {t(m.actions.delete)}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing ? (
        <GroupDialog
          key={editing === 'new' ? 'new' : editing.id}
          client={client}
          group={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={() => {
            void refresh();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={
          deleting?.force
            ? t(m.delete.usedTitle, { name: deleting.group.name })
            : t(m.delete.title, { name: deleting?.group.name ?? '' })
        }
        body={
          deleting?.force
            ? t(m.delete.usedBody)
            : t(m.delete.body, { count: deleting?.group.member_count ?? 0 })
        }
        confirmLabel={t(deleting?.force ? m.delete.force : m.delete.confirm)}
        destructive
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) void remove(target.group, target.force);
        }}
      />
    </>
  );
}
