import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  CATEGORY_SORT_VALUES,
  categoryCreate,
  categoryUpdate,
  type Category,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { blocksFromDoc, docFromBlocks } from '../../attributes';
import { CheckboxField, EntitySurface, Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { ImageField, RichTextEditor, type PickerOption } from '../../../shared/inputs';
import { Input, Select, useToast } from '../../../shared/ui';
import { useCategoryAccess } from '../hooks/use-categories';
import { categoryMessages as m } from '../lib/messages';
import { CategoryPicker } from './category-picker';

type Sort = (typeof CATEGORY_SORT_VALUES)[number];
type Values = {
  name: string;
  slug: string;
  parent: PickerOption | null;
  is_visible: boolean;
  description: Parameters<typeof RichTextEditor>[0]['value'];
  background: string | null;
  background_alt: string;
  icon: string | null;
  sort: Sort | '';
};

type CategoryFormProps = {
  /** Null creates a category. */
  category: Category | null;
  open: boolean;
  parent?: PickerOption | null | undefined;
  initialName?: string | undefined;
  onClose: () => void;
  onCreated?: ((created: Category) => void) | undefined;
};

const orNull = (text: string) => (text.trim() === '' ? null : text.trim());

/** The one form of a category, a dialog for create and edit (F25 §12.8.1). */
export function CategoryForm({
  category,
  open,
  parent = null,
  initialName,
  onClose,
  onCreated,
}: CategoryFormProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { client } = useCategoryAccess();
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, reset, formState, control } = useForm<Values>({
    defaultValues: {
      name: category?.name ?? initialName ?? '',
      slug: category?.slug ?? '',
      parent,
      is_visible: category?.is_visible ?? true,
      description: docFromBlocks(category?.description ?? null),
      background: category?.background_image?.asset_id ?? null,
      background_alt: category?.background_image?.alt ?? '',
      icon: category?.icon?.asset_id ?? null,
      sort: category?.default_sort ?? '',
    },
  });
  // Read here so that the form tracks which fields changed.
  const { dirtyFields, isDirty, isSubmitting } = formState;
  const background = useWatch({ control, name: 'background' });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    const fields = {
      name: values.name.trim(),
      is_visible: values.is_visible,
      background_asset_id: values.background,
      background_alt: values.background === null ? null : orNull(values.background_alt),
      icon_asset_id: values.icon,
      default_sort: values.sort === '' ? null : values.sort,
      ...(dirtyFields.description ? { description: blocksFromDoc(values.description) } : {}),
    };
    try {
      if (category === null) {
        const created = await callOperation(client, categoryCreate, {
          ...fields,
          ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
          ...(values.parent === null ? {} : { parent_id: values.parent.id }),
        });
        await queryClient.invalidateQueries();
        toast.show({ message: t(m.toast.created, { name: created.name }) });
        onClose();
        onCreated?.(created);
      } else {
        await callOperation(client, categoryUpdate, {
          ...fields,
          id: category.id,
          expected_version: category.version,
          slug: values.slug.trim(),
        });
        await queryClient.invalidateQueries();
        toast.show({ message: t(m.toast.saved, { name: fields.name }) });
        onClose();
      }
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.form.failed));
    }
  });

  return (
    <EntitySurface
      open={open}
      title={category === null ? t(m.createTitle) : category.name}
      mode={category === null ? 'create' : 'edit'}
      formId="category-form"
      canWrite
      dirty={isDirty}
      submitting={isSubmitting}
      onClose={onClose}
      onReset={() => {
        reset();
      }}
    >
      <form
        id="category-form"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          // A dialog over another form: its submit must not reach that form (FE-48b).
          event.stopPropagation();
          void save(event);
        }}
      >
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <Field id="category-name" label={t(m.form.name)}>
          <Input
            id="category-name"
            type="text"
            maxLength={250}
            aria-invalid={formState.errors.name ? true : undefined}
            {...register('name', { validate: (name) => name.trim() !== '' || t(m.form.required) })}
          />
          {formState.errors.name ? (
            <p role="alert" className="text-bad-fg text-xs">
              {formState.errors.name.message}
            </p>
          ) : null}
        </Field>
        <Field
          id="category-slug"
          label={t(m.form.slug)}
          hint={t(category === null ? m.form.slugHint : m.form.slugEditHint)}
        >
          <Input id="category-slug" type="text" {...register('slug')} />
        </Field>
        {category === null ? (
          <Controller
            control={control}
            name="parent"
            render={({ field }) => (
              <div className="flex flex-col gap-1">
                <CategoryPicker
                  label={t(m.form.parent)}
                  value={field.value}
                  onChange={field.onChange}
                />
                <p className="text-muted-fg text-xs">{t(m.form.parentHint)}</p>
              </div>
            )}
          />
        ) : null}
        <CheckboxField control={control} name="is_visible" label={t(m.form.visible)} />
        <Controller
          control={control}
          name="description"
          render={({ field }) => (
            <div className="flex flex-col gap-1">
              <span aria-hidden="true" className="text-sm font-medium">
                {t(m.form.description)}
              </span>
              <RichTextEditor
                label={t(m.form.description)}
                value={field.value}
                onChange={field.onChange}
              />
            </div>
          )}
        />
        <Controller
          control={control}
          name="background"
          render={({ field }) => (
            <ImageField
              label={t(m.form.background)}
              help={t(m.form.backgroundHint)}
              client={client}
              value={field.value}
              onChange={field.onChange}
              disabled={false}
            />
          )}
        />
        {background === null ? null : (
          <Field id="category-background-alt" label={t(m.form.backgroundAlt)}>
            <Input id="category-background-alt" maxLength={255} {...register('background_alt')} />
          </Field>
        )}
        <Controller
          control={control}
          name="icon"
          render={({ field }) => (
            <ImageField
              label={t(m.form.icon)}
              help={t(m.form.iconHint)}
              client={client}
              value={field.value}
              onChange={field.onChange}
              disabled={false}
            />
          )}
        />
        <Field id="category-sort" label={t(m.form.sort)}>
          <Controller
            control={control}
            name="sort"
            render={({ field }) => (
              <Select
                id="category-sort"
                value={field.value}
                onValueChange={field.onChange}
                options={[
                  { value: '', label: t(m.form.sortInherit) },
                  ...CATEGORY_SORT_VALUES.map((value) => ({
                    value,
                    label: t(m.form.sorts[value]),
                  })),
                ]}
              />
            )}
          />
        </Field>
      </form>
    </EntitySurface>
  );
}

/**
 * F25 §12.8.2 (BR-F25-56): the category form as a create dialog over another page, for entity
 * pickers. `onCreated` gets the new category; the page underneath keeps its state. The caller
 * offers it only with `categories:write`.
 */
export function CreateCategoryDialog({
  open,
  initialName,
  onCreated,
  onClose,
}: {
  open: boolean;
  initialName?: string;
  onCreated: (created: { id: string; name: string }) => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <CategoryForm
      category={null}
      open
      initialName={initialName}
      onCreated={onCreated}
      onClose={onClose}
    />
  );
}
