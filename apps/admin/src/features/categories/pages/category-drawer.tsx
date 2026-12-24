import { ApiRequestError, callOperation } from '@commerce/api-client';
import { categoryCreate, categoryDelete, categoryUpdate, type Category } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  CheckboxField,
  DetailList,
  DetailSheet,
  EntitySurface,
  Field,
  formMessages,
} from '../../../shared/form';
import { useRetained } from '../../../shared/hooks/use-retained';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, useToast } from '../../../shared/ui';
import { categoryQuery } from '../api/queries';
import { categoryMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = { name: string; slug: string; parent_id: string; is_visible: boolean };

type CategorySurfacesProps = {
  /** The open category's id, `new` for the create dialog, or nothing (F25 §12.8.1). */
  item: string | undefined;
  /** `1` while the edit dialog is open over the category's sheet. */
  edit: string | undefined;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onEdit: (id: string) => void;
  onCloseForm: () => void;
  onOpenItem: (id: string) => void;
};

/** What a category row opens: a read-only side sheet with Edit, and a centred dialog for create and edit. */
export function CategoryDrawer({
  item,
  edit,
  canWrite,
  canDelete,
  ...handlers
}: CategorySurfacesProps) {
  const viewId = item !== undefined && item !== 'new' ? item : undefined;
  const formTarget =
    item === 'new' ? (canWrite ? 'new' : undefined) : edit === '1' && canWrite ? viewId : undefined;
  const sheet = useRetained(viewId);
  const form = useRetained(formTarget);
  return (
    <>
      {sheet.value === undefined ? null : (
        <CategorySheet
          key={sheet.gen}
          id={sheet.value}
          open={sheet.open}
          canWrite={canWrite}
          onClose={handlers.onClose}
          onEdit={handlers.onEdit}
        />
      )}
      {form.value === undefined ? null : (
        <CategoryFormDialog
          key={form.gen}
          target={form.value}
          open={form.open}
          canWrite={canWrite}
          canDelete={canDelete}
          onClose={handlers.onClose}
          onCloseForm={handlers.onCloseForm}
          onOpenItem={handlers.onOpenItem}
        />
      )}
    </>
  );
}

function CategorySheet({
  id,
  open,
  canWrite,
  onClose,
  onEdit,
}: {
  id: string;
  open: boolean;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (id: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: category, isError } = useQuery(categoryQuery(api, environmentId, id));
  return (
    <DetailSheet
      open={open}
      title={category?.name ?? t(m.detail.title)}
      size="md"
      loading={category === undefined && !isError}
      failed={category === undefined && isError}
      onEdit={
        canWrite
          ? () => {
              onEdit(id);
            }
          : undefined
      }
      onClose={onClose}
    >
      {category ? (
        <DetailList
          rows={[
            { label: t(m.form.name), value: category.name },
            { label: t(m.form.slug), value: <span className="num">{category.slug}</span> },
            { label: t(m.detail.path), value: <span className="num">{category.slug_path}</span> },
            {
              label: t(m.form.visible),
              value: t(category.is_visible ? formMessages.yes : formMessages.no),
            },
            {
              label: t(m.columns.products),
              value: (
                <span className="num">
                  {t(m.detail.products, {
                    direct: format.number(category.product_count_direct),
                    total: format.number(category.product_count_total),
                  })}
                </span>
              ),
            },
          ]}
        />
      ) : null}
    </DetailSheet>
  );
}

function CategoryFormDialog({
  target,
  open,
  ...rest
}: {
  target: string;
  open: boolean;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onCloseForm: () => void;
  onOpenItem: (id: string) => void;
}) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = target === 'new';
  const { data: category } = useQuery({
    ...categoryQuery(api, environmentId, creating ? '' : target),
    enabled: !creating,
  });
  if (!creating && !category) return null;
  return <CategoryForm category={creating ? null : (category ?? null)} open={open} {...rest} />;
}

function CategoryForm({
  category,
  open,
  canWrite,
  canDelete,
  onClose,
  onCloseForm,
  onOpenItem,
  onCreated,
  initialName,
}: {
  category: Category | null;
  open: boolean;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onCloseForm: () => void;
  onOpenItem?: (id: string) => void;
  /** Create dialog over another page (F25 §12.8.2): gets the new category. */
  onCreated?: (created: { id: string; name: string }) => void;
  initialName?: string;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { register, handleSubmit, reset, formState, control } = useForm<Values>({
    defaultValues: {
      name: category?.name ?? initialName ?? '',
      slug: category?.slug ?? '',
      parent_id: '',
      is_visible: category?.is_visible ?? true,
    },
  });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    try {
      if (category === null) {
        const created = await callOperation(client, categoryCreate, {
          name: values.name.trim(),
          is_visible: values.is_visible,
          ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
          ...(values.parent_id.trim() === '' ? {} : { parent_id: values.parent_id.trim() }),
        });
        await queryClient.invalidateQueries();
        onCloseForm();
        onCreated?.(created);
        toast.show({
          message: t(m.toast.created, { name: created.name }),
          ...(onOpenItem && !onCreated
            ? {
                action: {
                  label: t(m.toast.view, { name: created.name }),
                  onSelect: () => {
                    onOpenItem(created.id);
                  },
                },
                durationMs: 10_000,
              }
            : {}),
        });
      } else {
        await callOperation(client, categoryUpdate, {
          id: category.id,
          expected_version: category.version,
          name: values.name.trim(),
          slug: values.slug.trim(),
          is_visible: values.is_visible,
        });
        await queryClient.invalidateQueries();
        onCloseForm();
        toast.show({ message: t(m.toast.saved, { name: values.name.trim() }) });
      }
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  const remove = async () => {
    if (category === null) return;
    try {
      await callOperation(client, categoryDelete, { id: category.id });
      await queryClient.invalidateQueries();
      setConfirming(false);
      onClose();
      toast.show({ message: t(m.toast.deleted, { name: category.name }) });
    } catch {
      setConfirming(false);
      setProblem(t(m.detail.deleteFailed));
    }
  };

  const disabled = !canWrite;
  return (
    <>
      <EntitySurface
        open={open}
        title={category === null ? t(m.createTitle) : category.name}
        mode={category === null ? 'create' : 'edit'}
        formId="category-form"
        canWrite={canWrite}
        dirty={formState.isDirty}
        submitting={formState.isSubmitting}
        onClose={onCloseForm}
        onReset={() => {
          reset();
        }}
        deleteAction={
          category && canDelete
            ? {
                label: t(m.detail.delete),
                onSelect: () => {
                  setConfirming(true);
                },
              }
            : undefined
        }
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
              disabled={disabled}
              {...register('name', { required: true })}
            />
          </Field>
          <Field id="category-slug" label={t(m.form.slug)} hint={t(m.form.slugHint)}>
            <Input id="category-slug" type="text" disabled={disabled} {...register('slug')} />
          </Field>
          {category === null ? (
            <Field id="category-parent" label={t(m.form.parent)} hint={t(m.form.parentHint)}>
              <Input id="category-parent" type="text" {...register('parent_id')} />
            </Field>
          ) : null}
          <CheckboxField
            control={control}
            name="is_visible"
            label={t(m.form.visible)}
            disabled={disabled}
          />
        </form>
      </EntitySurface>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        description={t(m.detail.deleteBody)}
      >
        <div className="flex justify-end gap-2">
          <Button
            onClick={() => {
              setConfirming(false);
            }}
          >
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void remove();
            }}
          >
            {t(m.detail.confirmDelete)}
          </Button>
        </div>
      </Dialog>
    </>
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
      canWrite
      canDelete={false}
      {...(initialName === undefined ? {} : { initialName })}
      onCreated={onCreated}
      onClose={onClose}
      onCloseForm={onClose}
    />
  );
}
