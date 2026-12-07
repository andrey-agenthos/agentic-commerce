import { ApiRequestError, callOperation } from '@commerce/api-client';
import { attributeCreate } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, Input, PageHeader, Select, Textarea } from '../../../shared/ui';
import { attributeGroupsQuery } from '../api/queries';
import { TypePicker } from '../components/type-picker';
import { slugOf } from '../lib/attribute-form';
import { isReferenceType, type AttributeKind, type InputType } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/attributes/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type CreateValues = {
  name: string;
  slug: string;
  description: string;
  group_id: string;
  entity_type: string;
};

const ENTITY_TYPES = [
  'product',
  'product_variant',
  'category',
  'collection',
  'page',
  'brand',
] as const;

function CreateForm({
  kind,
  type,
  onCreated,
}: {
  kind: AttributeKind;
  type: InputType;
  onCreated: (id: string) => void;
}) {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: groups } = useSuspenseQuery(attributeGroupsQuery(api, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, setValue, control, formState } = useForm<CreateValues>({
    defaultValues: { name: '', slug: '', description: '', group_id: '', entity_type: 'product' },
  });
  const name = useWatch({ control, name: 'name' });
  const group = useWatch({ control, name: 'group_id' });
  const entity = useWatch({ control, name: 'entity_type' });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      const created = await callOperation({ ...api, environmentId }, attributeCreate, {
        attribute_type: kind,
        input_type: type,
        name: values.name.trim(),
        ...(values.slug === '' ? {} : { slug: values.slug }),
        ...(values.description.trim() === '' ? {} : { description: values.description.trim() }),
        ...(values.group_id === '' ? {} : { group_id: values.group_id }),
        ...(isReferenceType(type) ? { entity_type: values.entity_type as 'product' } : {}),
      });
      onCreated(created.id);
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.createFailed));
    }
  });

  return (
    <form
      noValidate
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="attr-name" className="text-sm font-medium">
          {t(m.fields.name)}
        </label>
        <Input
          id="attr-name"
          aria-invalid={formState.errors.name ? true : undefined}
          {...register('name', { required: t(m.errors.nameRequired) })}
        />
        {formState.errors.name ? (
          <p role="alert" className="text-bad-fg text-xs">
            {formState.errors.name.message}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="attr-slug" className="text-sm font-medium">
          {t(m.fields.slug)}
        </label>
        <Input
          id="attr-slug"
          className="font-mono"
          placeholder={slugOf(name)}
          {...register('slug', {
            validate: (value) =>
              value === '' || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || t(m.errors.slugFormat),
          })}
        />
        {formState.errors.slug ? (
          <p role="alert" className="text-bad-fg text-xs">
            {formState.errors.slug.message}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="attr-description" className="text-sm font-medium">
          {t(m.fields.description)}
        </label>
        <Textarea id="attr-description" rows={3} {...register('description')} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="attr-group" className="text-sm font-medium">
          {t(m.fields.group)}
        </label>
        <Select
          id="attr-group"
          value={group}
          onValueChange={(next) => {
            setValue('group_id', next);
          }}
          options={[
            { value: '', label: t(m.fields.noGroup) },
            ...groups.items.map((entry) => ({ value: entry.id, label: entry.name })),
          ]}
        />
      </div>
      {isReferenceType(type) ? (
        <div className="flex flex-col gap-1">
          <label htmlFor="attr-entity" className="text-sm font-medium">
            {t(m.fields.entityType)}
          </label>
          <Select
            id="attr-entity"
            value={entity}
            onValueChange={(next) => {
              setValue('entity_type', next);
            }}
            options={ENTITY_TYPES.map((value) => ({ value, label: t(m.entities[value]) }))}
          />
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
          {t(m.createSubmit)}
        </Button>
      </div>
    </form>
  );
}

/** `/attributes/new`: the type picker, then the form of the chosen type (F06 §12.2). */
export function AttributeCreatePage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const kind: AttributeKind = search.kind ?? 'product_type';
  const type = search.type;

  return (
    <>
      <PageHeader title={type ? t(m.createTitle, { type: t(m.types[type]) }) : t(m.picker.title)} />
      <div className="p-6">
        {type ? (
          <CreateForm
            key={type}
            kind={kind}
            type={type}
            onCreated={(id) => {
              void router.navigate({
                to: '/$orgSlug/$storeSlug/$envSlug/attributes/$attributeId',
                params: { ...params, attributeId: id },
                search: {},
              });
            }}
          />
        ) : (
          <TypePicker
            kind={kind}
            onKindChange={(next) => {
              void navigate({ search: (previous) => ({ ...previous, kind: next }) });
            }}
            onPick={(picked) => {
              void navigate({ search: (previous) => ({ ...previous, type: picked }) });
            }}
          />
        )}
      </div>
    </>
  );
}
