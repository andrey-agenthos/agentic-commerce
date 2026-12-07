import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeGroupCreate,
  attributeGroupDelete,
  attributeGroupReorder,
  attributeGroupUpdate,
  type AttributeGroup,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  PageHeader,
  Select,
  Switch,
} from '../../../shared/ui';
import { attributeGroupsQuery } from '../api/queries';
import { slugOf } from '../lib/attribute-form';
import { attributesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/attributes/groups');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type GroupValues = {
  name: string;
  slug: string;
  applies_to: AttributeGroup['applies_to'];
  is_collapsed_by_default: boolean;
  visible_in_storefront: boolean;
};

const APPLIES = [
  { value: 'any', label: m.groups.appliesBoth },
  { value: 'product_type', label: m.groups.appliesProduct },
  { value: 'page_type', label: m.groups.appliesPage },
] as const;

function GroupDialog({
  client,
  group,
  open,
  onOpenChange,
  onSaved,
}: {
  client: ApiClientOptions;
  group: AttributeGroup | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, control, setValue, formState } = useForm<GroupValues>({
    defaultValues: {
      name: group?.name ?? '',
      slug: group?.slug ?? '',
      applies_to: group?.applies_to ?? 'any',
      is_collapsed_by_default: group?.is_collapsed_by_default ?? false,
      visible_in_storefront: group?.visible_in_storefront ?? true,
    },
  });
  const name = useWatch({ control, name: 'name' });
  const appliesTo = useWatch({ control, name: 'applies_to' });
  const collapsed = useWatch({ control, name: 'is_collapsed_by_default' });
  const visible = useWatch({ control, name: 'visible_in_storefront' });
  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const body = {
        name: values.name.trim(),
        ...(values.slug === '' ? {} : { slug: values.slug }),
        applies_to: values.applies_to,
        is_collapsed_by_default: values.is_collapsed_by_default,
        visible_in_storefront: values.visible_in_storefront,
      };
      if (group) await callOperation(client, attributeGroupUpdate, { ...body, id: group.id });
      else await callOperation(client, attributeGroupCreate, body);
      onSaved();
      onOpenChange(false);
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.groups.failed));
    }
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(group ? m.groups.editTitle : m.groups.createTitle)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.impact.cancel)}
          </Button>
          <Button variant="primary" type="submit" form="attribute-group-form">
            {t(m.groups.save)}
          </Button>
        </>
      }
    >
      <form
        id="attribute-group-form"
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.groups.name)}</span>
          <Input
            aria-invalid={formState.errors.name ? true : undefined}
            {...register('name', { required: t(m.errors.nameRequired) })}
          />
          {formState.errors.name ? (
            <span role="alert" className="text-bad-fg text-xs">
              {formState.errors.name.message}
            </span>
          ) : null}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.groups.slug)}</span>
          <Input className="font-mono" placeholder={slugOf(name)} {...register('slug')} />
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <span id="applies-label">{t(m.groups.appliesTo)}</span>
          <Select
            aria-label={t(m.groups.appliesTo)}
            value={appliesTo}
            onValueChange={(next) => {
              setValue('applies_to', next as GroupValues['applies_to']);
            }}
            options={APPLIES.map((entry) => ({ value: entry.value, label: t(entry.label) }))}
          />
        </div>
        <div className="flex items-center gap-3 text-sm">
          <Switch
            id="group-collapsed"
            checked={collapsed}
            onCheckedChange={(next) => {
              setValue('is_collapsed_by_default', next);
            }}
          />
          <label htmlFor="group-collapsed">{t(m.groups.collapsed)}</label>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <Switch
            id="group-visible"
            checked={visible}
            onCheckedChange={(next) => {
              setValue('visible_in_storefront', next);
            }}
          />
          <label htmlFor="group-visible">{t(m.groups.visible)}</label>
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

/** `/attributes/groups`: the groups that organize attributes (F06 §12.7). */
export function AttributeGroupsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useSuspenseQuery(attributeGroupsQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'attributes:write');
  const canDelete = can(dashboard.permissions, 'attributes:delete');
  const [editing, setEditing] = useState<AttributeGroup | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AttributeGroup | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['attribute_group.list'] });

  const move = async (index: number, by: -1 | 1) => {
    const ids = data.items.map((entry) => entry.id);
    const target = index + by;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target] as string, ids[index] as string];
    setProblem(null);
    try {
      await callOperation(client, attributeGroupReorder, { ordered_ids: ids });
      await refresh();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.groups.failed));
    }
  };

  return (
    <>
      <PageHeader
        title={t(m.groups.title)}
        actions={
          <div className="flex gap-2">
            <Button
              onClick={() => {
                void router.navigate({
                  to: '/$orgSlug/$storeSlug/$envSlug/attributes',
                  params,
                  search: {},
                });
              }}
            >
              {t(m.detail.back)}
            </Button>
            {canWrite ? (
              <Button
                variant="primary"
                onClick={() => {
                  setEditing('new');
                }}
              >
                {t(m.groups.create)}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg mb-3 text-sm">
            {problem}
          </p>
        ) : null}
        {data.items.length === 0 ? (
          <EmptyPanel title={t(m.groups.emptyTitle)} body={t(m.groups.empty)} />
        ) : (
          <table className="w-full max-w-3xl text-sm">
            <thead>
              <tr className="text-muted-fg border-border border-b text-left">
                <th className="py-2 font-medium">{t(m.groups.name)}</th>
                <th className="py-2 font-medium">{t(m.groups.appliesTo)}</th>
                <th className="py-2 text-right font-medium">{t(m.groups.attributes)}</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((group, index) => (
                <tr key={group.id} className="border-border h-11 border-b">
                  <td className="py-2">{group.name}</td>
                  <td className="py-2">
                    {t(
                      group.applies_to === 'product_type'
                        ? m.groups.appliesProduct
                        : group.applies_to === 'page_type'
                          ? m.groups.appliesPage
                          : m.groups.appliesBoth,
                    )}
                  </td>
                  <td className="num py-2 text-right">{group.attribute_count}</td>
                  <td className="py-2">
                    <div className="flex justify-end gap-1">
                      {canWrite ? (
                        <>
                          <Button
                            size="sm"
                            aria-label={t(m.groups.moveUp, { name: group.name })}
                            disabled={index === 0}
                            onClick={() => {
                              void move(index, -1);
                            }}
                          >
                            {t(m.groups.upGlyph)}
                          </Button>
                          <Button
                            size="sm"
                            aria-label={t(m.groups.moveDown, { name: group.name })}
                            disabled={index === data.items.length - 1}
                            onClick={() => {
                              void move(index, 1);
                            }}
                          >
                            {t(m.groups.downGlyph)}
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => {
                              setEditing(group);
                            }}
                          >
                            {t(m.groups.edit)}
                          </Button>
                        </>
                      ) : null}
                      {canDelete ? (
                        <Button
                          size="sm"
                          onClick={() => {
                            setDeleting(group);
                          }}
                        >
                          {t(m.groups.delete)}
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
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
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
        title={t(m.groups.deleteTitle, { name: deleting?.name ?? '' })}
        body={t(m.groups.deleteBody, { count: deleting?.attribute_count ?? 0 })}
        confirmLabel={t(m.groups.confirmDelete)}
        destructive
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (!target) return;
          void callOperation(client, attributeGroupDelete, { id: target.id })
            .then(refresh)
            .catch((error: unknown) => {
              const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
              setProblem(first?.message ?? t(m.groups.failed));
            });
        }}
      />
    </>
  );
}
